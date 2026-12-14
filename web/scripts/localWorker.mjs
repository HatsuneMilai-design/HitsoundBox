/** 本地种子脚本不能指向公网或跟随重定向写入其他环境。 */
export function localWorkerBase(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('[dev:seed] 仅允许 HTTP 本机 Worker 地址。');
  }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('[dev:seed] 仅允许 HTTP 本机 Worker 地址（localhost、127.0.0.1 或 ::1）。');
  }
  return url.origin;
}

export function fetchLocalWorker(base, pathname, options = {}, fetchImpl = fetch) {
  const origin = localWorkerBase(base);
  const url = new URL(pathname, origin);
  if (url.origin !== origin) throw new Error('[dev:seed] 仅允许本机 Worker 请求。');
  // 假登录需要读取本机 302 的 Set-Cookie；manual 同样不会跟随跳转。
  const redirect = options.redirect === 'manual' ? 'manual' : 'error';
  return fetchImpl(url.href, { ...options, redirect });
}
