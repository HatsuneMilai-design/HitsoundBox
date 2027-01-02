import { useEffect, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { isPerformanceModeActive } from './core/renderBudget';

async function decodeBackground(blob: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      return null;
    }
  }
  if (typeof Image === 'undefined' || !Image.prototype.decode) return null;
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function buildPreblurredBackgroundUrl(
  blob: Blob,
  { maxDim = 320, blurPx = 8 }: { maxDim?: number; blurPx?: number } = {},
): Promise<string | null> {
  if (typeof document === 'undefined' || !Number.isFinite(maxDim) || maxDim < 1 ||
      !Number.isFinite(blurPx) || blurPx < 0) return null;
  try {
    const image = await decodeBackground(blob);
    if (!image) return null;
    const output = document.createElement('canvas');
    try {
      const { width, height } = image;
      if (!width || !height) return null;
      const scale = Math.min(1, Math.floor(maxDim) / Math.max(width, height));
      const w = output.width = Math.max(1, Math.round(width * scale));
      const h = output.height = Math.max(1, Math.round(height * scale));
      const pad = Math.max(1, Math.ceil(blurPx * 3));
      const padded = document.createElement('canvas');
      padded.width = w + 2 * pad;
      padded.height = h + 2 * pad;
      const source = padded.getContext('2d');
      const ctx = output.getContext('2d');
      if (!source || !ctx || !('filter' in ctx)) return null;
      const spans = (size: number, scaled: number) => [
        [0, 1, 0, pad],
        [0, size, pad, scaled],
        [size - 1, 1, pad + scaled, pad],
      ];
      for (const [sx, sw, dx, dw] of spans(width, w)) {
        for (const [sy, sh, dy, dh] of spans(height, h)) {
          source.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);
        }
      }
      ctx.filter = 'blur(' + blurPx + 'px)';
      ctx.drawImage(padded, -pad, -pad);
    } finally {
      if ('close' in image) image.close();
    }
    const encoded = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, 'image/jpeg', 0.86));
    return encoded ? URL.createObjectURL(encoded) : null;
  } catch {
    return null;
  }
}

function subscribePerformanceMode(update: () => void) {
  if (typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-performance-mode'] });
  return () => observer.disconnect();
}

export function startBackgroundBlur(
  blob: Blob,
  bgBlurSeqRef: MutableRefObject<number>,
  publish: (result: { blob: Blob; url: string } | null) => void,
) {
  const seq = ++bgBlurSeqRef.current;
  let owned: string | null = null;
  void buildPreblurredBackgroundUrl(blob).then(url => {
    if (!url) return;
    if (seq !== bgBlurSeqRef.current) {
      URL.revokeObjectURL(url);
      return;
    }
    owned = url;
    publish({ blob, url });
  });
  return () => {
    bgBlurSeqRef.current++;
    if (owned) {
      URL.revokeObjectURL(owned);
      publish(null);
    }
  };
}

export function useBlurredBackground(blob: Blob | null, bgBlurSeqRef: MutableRefObject<number>): string | null {
  const disabled = useSyncExternalStore(subscribePerformanceMode, isPerformanceModeActive, () => false);
  const [result, setResult] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (blob && !disabled) return startBackgroundBlur(blob, bgBlurSeqRef, setResult);
  }, [blob, disabled, bgBlurSeqRef]);
  return !disabled && result?.blob === blob ? result.url : null;
}
