import { expect, it, vi } from 'vitest';
import { safeNextPath, apiAuthLogout } from '../../cloud/src/auth';
import type { Env } from '../../cloud/src/env';

it('allows the exact operations return path only', () => {
  expect(safeNextPath('/admin/operations')).toBe('/admin/operations');
  for (const path of ['/admin/operations/x', '/admin/operations?next=//other', '//admin/operations']) {
    expect(safeNextPath(path)).toBe('/');
  }
});

it('expires both logout cookies even with no session', async () => {
  const response = await apiAuthLogout(new Request('https://example.test/api/auth/logout'), {} as Env);
  const cookies = response.headers.get('set-cookie');
  expect(cookies).toMatch(/osl_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0; Secure/);
  expect(cookies).toMatch(/osl_signed_in=; SameSite=Lax; Path=\/; Max-Age=0; Secure/);
});

it('expires both cookies without reporting success when session deletion fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const prepare = vi.fn(() => { throw new Error('database offline'); });
  try {
    const request = new Request('https://example.test/api/auth/logout', {
      method: 'POST', headers: { cookie: 'osl_session=token; osl_signed_in=1' },
    });
    const response = await apiAuthLogout(request, { DB: { prepare } } as unknown as Env);
    expect(prepare).toHaveBeenCalledOnce();
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('database offline');
    const cookies = response.headers.get('set-cookie');
    expect(cookies).toMatch(/osl_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0; Secure/);
    expect(cookies).toMatch(/osl_signed_in=; SameSite=Lax; Path=\/; Max-Age=0; Secure/);
  } finally { log.mockRestore(); }
});
