// 「登录过」标记 cookie（2026-10-09 省额度）：会话 cookie 是 HttpOnly，前端看不见；登录成功时后端另发一个
// 不含任何敏感内容的 osl_signed_in=1（非 HttpOnly，与会话同寿命），匿名访客据此跳过每页一次的 /api/me
// （访客占大多数，每次都是 1 次请求 + D1 读）。这个标记只决定「要不要问服务器」，任何鉴权都不看它；
// 服务器说没登录时前端顺手删掉它。

export const SIGNED_IN_COOKIE = 'osl_signed_in';

export function hasSignedInCookie(cookie: string): boolean {
  return cookie.split(';').some((part) => part.trim() === `${SIGNED_IN_COOKIE}=1`);
}

/** 让浏览器立刻删掉标记的 cookie 串。 */
export function signedInCookieClear(): string {
  return `${SIGNED_IN_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
}

export function clearSignedInCookie(): void {
  try {
    if (typeof document !== 'undefined') document.cookie = signedInCookieClear();
  } catch {
    // A blocked cookie jar must not prevent local session cleanup.
  }
}
