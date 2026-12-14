/* eslint-disable @typescript-eslint/no-explicit-any -- 小值构造的恢复包预算夹具 */
import { describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';

vi.mock('../../cloud/src/guards', async original => ({
  ...await original<typeof import('../../cloud/src/guards')>(),
  requireRole: async () => ({ user: { id: 1, role: 'superadmin' } }),
}));
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { apiAdminBackupRestore } from '../../cloud/src/adminOps';

function request(files: Record<string, Uint8Array>, level: 0 | 6 = 0) {
  const data = zipSync(files, { level });
  const form = new FormData();
  form.set('file', new File([data], 'backup.zip', { type: 'application/zip' }));
  return new Request('https://local.test/api/admin/backup/restore', { method: 'POST', body: form });
}

const env = { DB: {}, SOUNDS: {} } as any;

describe('管理员恢复 ZIP 内存预算', () => {
  it('压缩包超过 8MiB 时在读入完整 FormData 前拒绝并引导离线迁移', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(chunk); },
    });
    const response = await apiAdminBackupRestore(new Request('https://local.test/api/admin/backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: string }), env);

    expect(response.status).toBe(413);
    const payload = await response.json() as any;
    expect(payload.error).toContain('压缩 8MB');
    expect(payload.error).toContain('离线迁移');
  });

  it('解压后超过 32MiB 时拒绝，即使压缩包本身很小', async () => {
    const response = await apiAdminBackupRestore(request({
      'meta/settings.json': new Uint8Array(33 * 1024 * 1024),
    }, 6), env);

    expect(response.status).toBe(413);
    expect((await response.json() as any).error).toContain('解压 32MB');
  });

  it('条目数超过 128 时拒绝且不进入表解析/写入', async () => {
    const files = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`meta/table-${i}.json`, new Uint8Array([i])]));
    const response = await apiAdminBackupRestore(request(files), env);

    expect(response.status).toBe(413);
    expect((await response.json() as any).error).toContain('条目 128');
  });
});
