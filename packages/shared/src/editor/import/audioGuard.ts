import { getPlatformAdapter } from '../../platform/adapter';

export const OSZ_MAX_AUDIO_SECONDS = 45 * 60;
export const OSZ_MAX_DECODED_PCM_BYTES = 512 * 1024 * 1024;

/**
 * 探测 .osz 主音轨头信息，拦截超长或高压缩比导致的解码后 PCM 内存炸弹。
 * 若容器头无法被 music-metadata 解析则放行，交由浏览器 decodeAudioData 兜底。
 */
export async function assertOszAudioWithinBudget(
  bytes: Uint8Array,
  contextSampleRate = 48000,
): Promise<void> {
  let duration: number | undefined;
  let sampleRate: number | undefined;
  let numberOfChannels: number | undefined;
  const adapter = getPlatformAdapter();
  try {
    ({ duration, sampleRate, numberOfChannels } = await adapter.readAudioFormat(bytes));
  } catch {
    return;
  }
  if (!duration || !Number.isFinite(duration) || duration <= 0) return;
  if (duration > OSZ_MAX_AUDIO_SECONDS) {
    throw new Error('主音轨时长超过 45 分钟上限，为避免内存溢出已取消导入');
  }
  const channels = Math.max(1, numberOfChannels && Number.isFinite(numberOfChannels) ? numberOfChannels : 2);
  const safeCtxRate = Number.isFinite(contextSampleRate) && contextSampleRate > 0 ? contextSampleRate : 48000;
  const rate = Math.max(sampleRate && Number.isFinite(sampleRate) ? sampleRate : safeCtxRate, safeCtxRate);
  const estimatedBytes = Math.ceil(duration * rate) * channels * 4;
  if (estimatedBytes > OSZ_MAX_DECODED_PCM_BYTES) {
    throw new Error('主音轨预估解码内存超过 512 MiB 上限，已取消导入');
  }
}
