// signalsmith-stretch 无官方类型声明；最小面声明（以包内 README/dist 为准）。
declare module 'signalsmith-stretch' {
  /** SignalsmithStretch(audioContext, ?channelOptions) → Promise<StretchNode（AudioWorkletNode + 扩展方法）>。 */
  const create: (audioContext: unknown, options?: unknown) => Promise<unknown>;
  export default create;
}
