// fs stub：emscripten node 分支只在读文件时用到 fs；
// 我们走 instantiateWasm 预编译模块，不会触发读文件，提供空实现即可。
export default {};
export function readFileSync() { throw new Error('fs.readFileSync 在 Workers 中不可用'); }
