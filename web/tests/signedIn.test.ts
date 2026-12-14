// 「登录过」标记 cookie（2026-10-09 省额度）：会话 cookie 是 HttpOnly，前端看不见；登录成功时另发一个
// 不含任何敏感内容的 osl_signed_in=1（非 HttpOnly，与会话同寿命），匿名访客据此跳过每页一次的 /api/me。
// 这个标记只用来决定「要不要问服务器」，任何鉴权都不看它。

import { describe, expect, it } from 'vitest';
import { hasSignedInCookie, SIGNED_IN_COOKIE, signedInCookieClear } from '@/lib/signedIn';

describe('hasSignedInCookie', () => {
  it('只认 osl_signed_in=1；缺失 / 其他值 / 前缀相似的名字都不算', () => {
    expect(SIGNED_IN_COOKIE).toBe('osl_signed_in');
    expect(hasSignedInCookie('osl_signed_in=1')).toBe(true);
    expect(hasSignedInCookie('a=b; osl_signed_in=1; c=d')).toBe(true);
    expect(hasSignedInCookie('osl_signed_in=0')).toBe(false);
    expect(hasSignedInCookie('')).toBe(false);
    expect(hasSignedInCookie('xosl_signed_in=1')).toBe(false);
    expect(hasSignedInCookie('osl_signed_in_x=1')).toBe(false);
  });
});

describe('signedInCookieClear', () => {
  it('是一条让浏览器立刻删掉标记的 cookie 串', () => {
    expect(signedInCookieClear()).toMatch(/^osl_signed_in=; Max-Age=0; Path=\/; SameSite=Lax$/);
  });
});
