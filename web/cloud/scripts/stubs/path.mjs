// path 模块的最小 stub：amdefine 只用 dirname；emscripten glue 的 node 分支在 Workers 不会执行
export const sep = '/';
export const delimiter = ':';
export function dirname(p) { const i = String(p).lastIndexOf('/'); return i <= 0 ? (i === 0 ? '/' : '.') : String(p).slice(0, i); }
export function join(...a) { return a.join('/'); }
export function resolve(...a) { return a.join('/'); }
export function normalize(s) { return String(s); }
export function basename(p) { return String(p).split('/').pop(); }
export default { sep, delimiter, dirname, join, resolve, normalize, basename };
