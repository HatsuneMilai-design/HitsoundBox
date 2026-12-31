/** Personal osu!standard skin data, stored independently from beatmap projects. */
export type SkinRgb = [number, number, number];

/** osu! SkinConfiguration.LATEST_VERSION at the pinned lazer reference. */
export const LATEST_LEGACY_SKIN_VERSION = 2.7;

export interface SkinConfig {
  /** Missing on previously saved skins; use latest when the original ini is unavailable. */
  legacyVersion?: number;
  hitCirclePrefix: string;
  hitCircleOverlap: number;
  overlayAboveNumber: boolean;
  comboColours: SkinRgb[];
  sliderBorder?: SkinRgb;
  sliderTrackOverride?: SkinRgb;
  sliderBallTint: boolean;
  sliderBallColour?: SkinRgb;
}

export interface ImportedSkin {
  id: string;
  name: string;
  author: string;
  importedAt: number;
  config: SkinConfig;
  /** Normalized lowercase paths relative to skin.ini, with original extensions. */
  files: Record<string, Blob>;
  warnings: string[];
}

export const DEFAULT_SKIN_CONFIG: Readonly<SkinConfig> = {
  legacyVersion: LATEST_LEGACY_SKIN_VERSION,
  hitCirclePrefix: 'default',
  hitCircleOverlap: -2,
  overlayAboveNumber: true,
  comboColours: [],
  sliderBallTint: false,
};

export const SKIN_LIMITS = {
  maxArchiveBytes: 128 * 1024 * 1024,
  maxEntries: 5000,
  maxFileBytes: 16 * 1024 * 1024,
  maxSkinBytes: 64 * 1024 * 1024,
  maxIniBytes: 256 * 1024,
  maxFiles: 256,
  maxImageSide: 4096,
  maxImagePixels: 32 * 1024 * 1024,
  maxSavedSkins: 12,
  maxSavedBytes: 256 * 1024 * 1024,
} as const;
