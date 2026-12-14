// Exact U+F054 glyph from the FontAwesome5 Solid atlas used by osu-framework
// 2026.1030.0. Attribution and licences accompany the unchanged atlas in public/.
export const DEFAULT_ARROW_ATLAS_URL = '/fonts/lazer/FontAwesome-Solid_7.png';
export const DEFAULT_ARROW_GLYPH = { x: 742, y: 696, width: 49, height: 81 } as const;
let atlas: HTMLImageElement | null = null;
let loading: Promise<HTMLImageElement | null> | null = null;
export function defaultReverseArrowAtlas(): HTMLImageElement | null { return atlas; }
export function loadDefaultReverseArrowAtlas(): Promise<HTMLImageElement | null> {
  if (loading) return loading;
  if (typeof Image === 'undefined') return Promise.resolve(null);
  loading = new Promise(resolve => {
    const image = new Image();
    image.onload = () => { atlas = image; resolve(image); };
    image.onerror = () => { loading = null; resolve(null); };
    image.src = DEFAULT_ARROW_ATLAS_URL;
  });
  return loading;
}
