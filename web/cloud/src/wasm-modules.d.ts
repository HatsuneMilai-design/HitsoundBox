/**
 * CompiledWasm 模块声明：wrangler/miniflare 的 CompiledWasm 规则把 *.wasm
 * import 解析为预编译 WebAssembly.Module（workerd 禁止从字节 instantiate）。
 * 实际文件由 scripts/build.mjs 复制到产物目录的 wasm/ 子目录。
 */
declare module '*.wasm' {
  const module: WebAssembly.Module;
  export default module;
}
