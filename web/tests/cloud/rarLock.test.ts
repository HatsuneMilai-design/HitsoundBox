import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveArchiveLimits } from '../../cloud/src/archiveBudget';
import { openRarArchive } from '../../cloud/src/rarExtractor';

const unrarState = {
  singleton: {
    HEAPU8: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]),
    extractor: null as unknown,
  },
  instances: [] as FakeExtractor[],
};

class FakeExtractor {
  readonly id: number;
  readonly bytes: Uint8Array;
  dataFiles: Record<string, { file: { readAll: () => Uint8Array } }> = {};
  dataFileMap: Record<number, string> = {};
  _archive: unknown = null;
  extractCalls = 0;
  closeArcCalls = 0;

  constructor(_unrar: unknown, bytes: Uint8Array) {
    this.id = unrarState.instances.length + 1;
    this.bytes = bytes;
    unrarState.instances.push(this);
  }

  getFileList() {
    return {
      arcHeader: { flags: { headerEncrypted: false } },
      fileHeaders: [
        {
          name: 'kick.wav',
          flags: { directory: false, encrypted: false },
          unpSize: 4,
          packSize: 4,
        },
      ],
    };
  }

  create(name: string): number {
    this.dataFileMap[1] = name;
    this.dataFiles[name] = { file: { readAll: () => new Uint8Array() } };
    return 1;
  }

  write(): boolean {
    return true;
  }

  getExtractedFileName(name: string): string {
    return name;
  }

  closeArc(): void {
    this.closeArcCalls += 1;
    this._archive = null;
  }

  extract({ files }: { files: string[] }) {
    this.extractCalls += 1;
    this._archive = { active: true };
    const name = files[0];
    const fd = this.create(name);
    this.write(fd, 0, 4);
    const out = this.dataFiles[name].file.readAll();
    return {
      files: [
        {
          fileHeader: { name },
          extraction: out,
        },
      ],
    };
  }
}

const RAR_HEADER = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
const limits = resolveArchiveLimits();

function openFakeRar() {
  return openRarArchive(RAR_HEADER, limits, {
    getUnrar: async () => unrarState.singleton,
    ExtractorData: FakeExtractor,
    validateMetadata: () => {},
  });
}

describe('A10: archiveReader RAR 单例锁所有权围栏与活跃提取 TTL 续期', () => {
  afterEach(() => {
    vi.useRealTimers();
    unrarState.singleton.extractor = null;
    unrarState.instances.length = 0;
  });

  it('旧句柄超时失权后，extract() 被所有权令牌围栏拒绝且绝不触碰共享 unrar.extractor', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00.000Z'));

    const handleA = await openFakeRar();
    let handleB: Awaited<ReturnType<typeof openFakeRar>> | null = null;
    try {
      const extractorA = unrarState.instances[0];
      expect(unrarState.singleton.extractor).toBe(extractorA);

      // 推进超过 30s TTL（handleA 未再活跃提取），允许并发 handleB 合法接管锁
      vi.advanceTimersByTime(31_000);
      handleB = await openFakeRar();
      const extractorB = unrarState.instances[1];
      expect(unrarState.singleton.extractor).toBe(extractorB);

      // 失权的 handleA 醒来尝试提取：必须被围栏拒绝，且绝不能调用 extractorA.extract / closeArc 或影响 extractorB
      await expect(handleA.extract(handleA.entries[0])).rejects.toMatchObject({ status: 503 });
      expect(extractorA.extractCalls).toBe(0);
      expect(extractorA.closeArcCalls).toBe(0);
      expect(unrarState.singleton.extractor).toBe(extractorB);

      // handleB 自身提取保持正常
      const outB = await handleB.extract(handleB.entries[0]);
      expect(Array.from(outB)).toEqual([0x52, 0x49, 0x46, 0x46]);
      expect(extractorB.extractCalls).toBe(1);

      await handleA.dispose();
      // 旧句柄 dispose 不能释放新句柄持有的锁
      const outB2 = await handleB.extract(handleB.entries[0]);
      expect(Array.from(outB2)).toEqual([0x52, 0x49, 0x46, 0x46]);
    } finally {
      await handleA.dispose();
      await handleB?.dispose();
    }
  });

  it('持锁活跃提取期间持续续期 TTL，超过 30s 的正常大包扫描不会被并发请求抢锁', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00.000Z'));

    const handleA = await openFakeRar();
    const extractorA = unrarState.instances[0];

    // 每 20s 提取一个文件，累计 40s > 原始 30s TTL
    vi.advanceTimersByTime(20_000);
    await handleA.extract(handleA.entries[0]);
    vi.advanceTimersByTime(20_000);

    // T=40s 时发起并发 handleB，在 B 的 10s 等待窗口内 handleA 于 T=45s 再次活跃提取续期
    const pendingB = openFakeRar();
    pendingB.catch(() => {});
    await vi.advanceTimersByTimeAsync(5_000);
    await handleA.extract(handleA.entries[0]);
    await vi.advanceTimersByTimeAsync(6_000);

    await expect(pendingB).rejects.toMatchObject({ status: 503 });
    expect(unrarState.singleton.extractor).toBe(extractorA);

    await handleA.dispose();
  });
});
