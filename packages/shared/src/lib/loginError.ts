const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  missing_code: '登录链接缺少 code 参数，请重新点击登录',
  state_mismatch: '登录状态校验失败（链接已过期或浏览器拦截了 Cookie），请重新登录',
  oauth_failed: 'osu! 登录失败，请稍后重试',
};

function formatRateLimitedWait(retryAfter?: string | null): string {
  const trimmed = retryAfter?.trim() ?? '';
  if (!/^\d+$/.test(trimmed)) return '5–10 分钟';
  const secs = Number(trimmed);
  if (!Number.isSafeInteger(secs) || secs <= 0 || secs > 86_400) return '5–10 分钟';
  if (secs >= 3600) return `约 ${Math.ceil(secs / 3600)} 小时`;
  if (secs >= 60) return `约 ${Math.ceil(secs / 60)} 分钟`;
  return `约 ${secs} 秒`;
}

/** 将服务端返回的不透明 login_error 错误码映射为固定提示文案，拒绝未识别的任意查询参数原文。 */
export function resolveLoginErrorMessage(
  code: string | null | undefined,
  retryAfter?: string | null,
): string | null {
  if (typeof code !== 'string') return null;
  const normalized = code.trim();
  if (!normalized) return null;
  if (normalized === 'rate_limited') {
    return `osu! 接口暂时限流，请过 ${formatRateLimitedWait(retryAfter)} 再登录，期间不要反复点击登录或刷新页面`;
  }
  return Object.prototype.hasOwnProperty.call(LOGIN_ERROR_MESSAGES, normalized)
    ? LOGIN_ERROR_MESSAGES[normalized]
    : null;
}
