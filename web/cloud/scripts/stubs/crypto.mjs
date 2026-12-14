// crypto stub：emscripten 用它做 wasm 熵源（randomFillSync），转到 WebCrypto。
export function randomFillSync(view) {
  // getRandomValues 单次上限 65536 字节
  for (let o = 0; o < view.length; o += 65536) {
    globalThis.crypto.getRandomValues(view.subarray(o, Math.min(o + 65536, view.length)));
  }
  return view;
}
export default { randomFillSync };
