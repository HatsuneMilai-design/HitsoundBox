/**
 * probe-reader.mjs — archiveReader 的 miniflare 单元探针（smoke 阶段 4 用）。
 * 端点：
 *   GET /detect?hex=<hex>&name=<filename>  → detectArchiveFormat 结果
 *   GET /open/<fmt>                        → openArchive(fakeBucket(fixture))：
 *                                            条目清单 + 代表文件的解压字节校验
 * fixture 直接内嵌（binary loader），fake bucket 只实现 get(range)。
 */
import {
  detectArchiveFormat,
  openArchive,
  ARCHIVE_FORMAT_LABEL,
} from '../src/archiveReader';
import rarBytes from '../.fixtures/FolderTest.rar';
import sevenZipBytes from '../.fixtures/pack.7z';
import tarBytes from '../.fixtures/pack.tar';
import tarGzBytes from '../.fixtures/pack.tar.gz';
import tarBz2Bytes from '../.fixtures/pack.tar.bz2';
import tarXzBytes from '../.fixtures/pack.tar.xz';

const FIXTURES = {
  rar: rarBytes,
  '7z': sevenZipBytes,
  tar: tarBytes,
  'tar.gz': tarGzBytes,
  'tar.bz2': tarBz2Bytes,
  'tar.xz': tarXzBytes,
};
// 每个格式断言一个代表文件
const PICK = {
  rar: 'Folder1/Folder Space/long.txt',
  '7z': 'kick.wav',
  tar: 'kick.wav',
  'tar.gz': 'kick.wav',
  'tar.bz2': 'kick.wav',
  'tar.xz': 'kick.wav',
};

const fakeBucket = (bytes) => ({
  async head() { return { size: bytes.length }; },
  async get(_key, opts) {
    const range = opts?.range;
    const slice = range
      ? bytes.subarray(range.offset, range.offset + range.length)
      : bytes;
    return { body: new Response(slice).body, arrayBuffer: async () => slice.slice().buffer };
  },
});

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

export default {
  async fetch(req) {
    const u = new URL(req.url);
    try {
      if (u.pathname === '/detect') {
        const h = u.searchParams.get('hex') ?? '';
        const bytes = new Uint8Array(h.match(/../g)?.map((x) => parseInt(x, 16)) ?? []);
        return Response.json({
          format: detectArchiveFormat(bytes, u.searchParams.get('name') ?? ''),
          label: ARCHIVE_FORMAT_LABEL,
        });
      }
      if (u.pathname.startsWith('/open/')) {
        const fmt = u.pathname.slice('/open/'.length);
        const bytes = FIXTURES[fmt];
        if (!bytes) return Response.json({ error: 'unknown fixture' }, { status: 404 });
        const arc = await openArchive(fakeBucket(bytes), `pack.${fmt}`, `x.${fmt}`);
        const entries = arc.entries.map((e) => ({
          name: e.name,
          dir: e.dir,
          size: e.size,
          compressed: e.compressed,
        }));
        const target = arc.entries.find((e) => e.name === PICK[fmt]);
        let extracted = null;
        if (target) {
          const data = await arc.extract(target);
          extracted = { len: data.length, head64: hex(data.subarray(0, 64)) };
        }
        await arc.dispose();
        return Response.json({ format: arc.format, entries, extracted });
      }
      return new Response('ok');
    } catch (e) {
      return Response.json(
        { error: String(e?.message ?? e), status: e?.status ?? 500 },
        { status: 200 }, // 断言错误文案也走 200 回包，由 smoke 比对
      );
    }
  },
};
