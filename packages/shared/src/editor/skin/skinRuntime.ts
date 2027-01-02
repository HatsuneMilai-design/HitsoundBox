import { getSharedAudioContext, type AudioBufferLike } from '../audio/trackPlayer';
import { decodeAudioDataWithFallback } from '../../lib/audio/wavFallback';
import { CustomSkinRenderer } from './skinRenderer';
import { isSupportedSkinFile, skinImageSize } from './skinImport';
import { SKIN_LIMITS, type ImportedSkin } from './types';

const IMAGE = /\.(png|jpe?g|webp)$/;
const AUDIO = /\.(wav|ogg|mp3)$/;
const MAX_PCM_BYTES = 64 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 30;

export interface CustomSkinRuntime {
  renderer: CustomSkinRenderer;
  sampleUrl: (bank: string, name: string) => string | null;
  /** Decoded samples, keyed by object URL, ready to prime the editor sample cache. */
  decoded: Map<string, AudioBufferLike>;
  dispose: () => void;
}

function logicalKey(path: string): string { return path.replace(/\.(png|jpe?g|webp|wav|ogg|mp3)$/, '').replace(/@2x$/, ''); }
function fileRank(path: string): number {
  const extension = path.split('.').pop()!;
  const rank = ({ png: 0, webp: 1, jpg: 2, jpeg: 3, wav: 0, ogg: 1, mp3: 2 } as Record<string, number>)[extension] ?? 9;
  return (path.includes('@2x.') ? 0 : 10) + rank;
}

function loadImage(blob: Blob): Promise<{ image: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    const timer = setTimeout(() => fail('图片读取超时'), 15000);
    let settled = false;
    const clean = () => { settled = true; clearTimeout(timer); image.onload = null; image.onerror = null; };
    const fail = (message: string) => {
      if (settled) return;
      clean();
      image.removeAttribute('src');
      URL.revokeObjectURL(url);
      reject(new Error(message));
    };
    image.onload = async () => {
      const width = image.naturalWidth, height = image.naturalHeight;
      if (!width || !height || width > SKIN_LIMITS.maxImageSide || height > SKIN_LIMITS.maxImageSide) { fail('图片尺寸超过限制或无法读取'); return; }
      await Promise.resolve().then(() => image.decode?.()).catch(() => undefined);
      if (settled) return;
      clean(); resolve({ image, url });
    };
    image.onerror = () => fail('浏览器无法解码这张图片');
    image.src = url;
  });
}

/** Validate resources before making the new skin visible or changing its saved selection. */
export async function prepareSkinRuntime(skin: ImportedSkin): Promise<{ skin: ImportedSkin; runtime: CustomSkinRuntime }> {
  const resources = Object.entries(skin.files);
  if (resources.length > SKIN_LIMITS.maxFiles || resources.reduce((sum, [, blob]) => sum + blob.size, 0) > SKIN_LIMITS.maxSkinBytes || resources.some(([path, blob]) => path.startsWith('/') || path.includes('\\') || path.split('/').includes('..') || blob.size > SKIN_LIMITS.maxFileBytes)) throw new Error('皮肤文件路径或容量不符合限制');
  const images: Record<string, HTMLImageElement> = Object.create(null);
  const densities: Record<string, number> = Object.create(null);
  const samples = new Map<string, string>();
  const decoded = new Map<string, AudioBufferLike>();
  const files: Record<string, Blob> = Object.create(null);
  const warnings = [...skin.warnings];
  const urls = new Set<string>();
  const groups = new Map<string, [string, Blob][]>();
  for (const [rawPath, blob] of resources) {
    const path = rawPath.toLowerCase();
    if ((!IMAGE.test(path) && !AUDIO.test(path)) || !isSupportedSkinFile(path, skin.config)) continue;
    const key = logicalKey(path);
    groups.set(key, [...groups.get(key) ?? [], [path, blob]]);
  }
  let pixels = 0;
  let pcmBytes = 0;
  try {
    for (const [key, candidates] of groups) {
      for (const [path, blob] of candidates.sort((a, b) => fileRank(a[0]) - fileRank(b[0]) || a[0].localeCompare(b[0]))) {
        try {
          if (IMAGE.test(path)) {
            const header = skinImageSize(new Uint8Array(await blob.arrayBuffer()), path);
            if (!header.width || !header.height || header.width > SKIN_LIMITS.maxImageSide || header.height > SKIN_LIMITS.maxImageSide || pixels + header.width * header.height > SKIN_LIMITS.maxImagePixels) throw new Error('图片尺寸或皮肤总像素超过限制');
            const loaded = await loadImage(blob);
            const nextPixels = pixels + loaded.image.naturalWidth * loaded.image.naturalHeight;
            if (nextPixels > SKIN_LIMITS.maxImagePixels) {
              loaded.image.removeAttribute('src'); URL.revokeObjectURL(loaded.url);
              throw new Error('皮肤图片总像素超过限制');
            }
            pixels = nextPixels;
            images[key] = loaded.image;
            densities[key] = path.includes('@2x.') ? 2 : 1;
            urls.add(loaded.url);
          } else {
            const { parseBlob } = await import('music-metadata');
            const metadata = await parseBlob(blob, { duration: true, skipCovers: true });
            const { duration, sampleRate, numberOfChannels } = metadata.format;
            if (!duration || !sampleRate || !numberOfChannels || !Number.isFinite(duration) || duration > MAX_AUDIO_SECONDS || numberOfChannels < 1 || numberOfChannels > 2 || sampleRate > 192000 || sampleRate < 8000) throw new Error('音效需为 30 秒内、8～192 kHz 的单声道或双声道音频');
            const context = getSharedAudioContext();
            const estimate = Math.ceil(duration * Math.max(sampleRate, context.sampleRate ?? sampleRate)) * numberOfChannels * 4;
            if (pcmBytes + estimate > MAX_PCM_BYTES) throw new Error('音效解码总容量超过 64 MiB');
            const buffer = await decodeAudioDataWithFallback(context, await blob.arrayBuffer(), { allowSilentEmpty: false });
            const actualBytes = buffer.getChannelData(0).length * buffer.numberOfChannels * 4;
            if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || buffer.duration > MAX_AUDIO_SECONDS || buffer.numberOfChannels < 1 || buffer.numberOfChannels > 2 || buffer.sampleRate > 192000 || !Number.isFinite(actualBytes) || actualBytes <= 0 || pcmBytes + actualBytes > MAX_PCM_BYTES) throw new Error('音效实际解码结果超过容量或时长限制');
            pcmBytes += actualBytes;
            const url = URL.createObjectURL(blob);
            samples.set(key, url); decoded.set(url, buffer); urls.add(url);
          }
          files[path] = blob;
          break;
        } catch (error) {
          warnings.push(`「${path}」已跳过：${error instanceof Error ? error.message : '资源无法读取'}`);
        }
      }
    }
    if (!Object.keys(files).length) throw new Error('皮肤中没有可以正常读取的物件图片、数字或游戏音效');
    let disposed = false;
    const renderer = new CustomSkinRenderer(images, skin.config, densities);
    renderer.prewarm();
    const runtime: CustomSkinRuntime = {
      renderer,
      sampleUrl: (bank, name) => disposed ? null : samples.get(`${bank}-${name}`.toLowerCase()) ?? samples.get(name.toLowerCase()) ?? null,
      decoded,
      dispose() {
        if (disposed) return;
        disposed = true;
        runtime.renderer.dispose();
        for (const image of Object.values(images)) image.removeAttribute('src');
        for (const url of urls) URL.revokeObjectURL(url);
        urls.clear(); samples.clear(); decoded.clear();
      },
    };
    return { skin: { ...skin, files, warnings: [...new Set(warnings)] }, runtime };
  } catch (error) {
    for (const image of Object.values(images)) image.removeAttribute('src');
    for (const url of urls) URL.revokeObjectURL(url);
    throw error;
  }
}
