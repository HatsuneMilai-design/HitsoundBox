import type { ImportedSkin, SkinConfig } from './types';

export const OSU_STABLE_SKIN_ID = 'builtin:osu-stable';

export interface BuiltinSkinDescriptor {
  id: string;
  name: string;
  author: string;
  baseUrl: string;
  files: readonly string[];
  config: SkinConfig;
  previewCircleUrl: string;
  previewOverlayUrl: string;
  previewDigitUrl: string;
}

const OSU_STABLE_FILES = [
  'hitcircle@2x.png',
  'hitcircleoverlay@2x.png',
  'approachcircle@2x.png',
  'reversearrow@2x.png',
  'sliderb-nd@2x.png',
  'sliderb-spec@2x.png',
  'sliderb0@2x.png',
  'sliderb1@2x.png',
  'sliderb2@2x.png',
  'sliderb3@2x.png',
  'sliderb4@2x.png',
  'sliderb5@2x.png',
  'sliderb6@2x.png',
  'sliderb7@2x.png',
  'sliderb8@2x.png',
  'sliderb9@2x.png',
  'sliderfollowcircle@2x.png',
  'sliderscorepoint@2x.png',
  'default-0@2x.png',
  'default-1@2x.png',
  'default-2@2x.png',
  'default-3@2x.png',
  'default-4@2x.png',
  'default-5@2x.png',
  'default-6@2x.png',
  'default-7@2x.png',
  'default-8@2x.png',
  'default-9@2x.png',
] as const;

export const BUILTIN_SKINS: readonly BuiltinSkinDescriptor[] = [
  {
    id: OSU_STABLE_SKIN_ID,
    name: 'osu!stable 默认',
    author: 'ppy',
    baseUrl: '/skins/osu-stable',
    files: OSU_STABLE_FILES,
    config: {
      legacyVersion: 2,
      hitCirclePrefix: 'default',
      hitCircleOverlap: -2,
      overlayAboveNumber: true,
      comboColours: [
        [255, 192, 0],
        [0, 202, 0],
        [18, 124, 255],
        [242, 24, 57],
      ],
      sliderBorder: [255, 255, 255],
      sliderBallTint: false,
      sliderBallColour: [2, 170, 255],
    },
    previewCircleUrl: '/skins/osu-stable/hitcircle@2x.png',
    previewOverlayUrl: '/skins/osu-stable/hitcircleoverlay@2x.png',
    previewDigitUrl: '/skins/osu-stable/default-1@2x.png',
  },
];

export function isBuiltinSkinId(id: string | null | undefined): boolean {
  return id !== null && id !== undefined && BUILTIN_SKINS.some(skin => skin.id === id);
}

export function getBuiltinSkin(id: string | null | undefined): BuiltinSkinDescriptor | undefined {
  if (!id) return undefined;
  return BUILTIN_SKINS.find(skin => skin.id === id);
}

function hasPngHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a;
}

export async function loadBuiltinSkin(id: string): Promise<ImportedSkin> {
  const descriptor = getBuiltinSkin(id);
  if (!descriptor) throw new Error('内置皮肤不存在');
  const entries = await Promise.all(
    descriptor.files.map(async file => {
      const response = await fetch(`${descriptor.baseUrl}/${file}`);
      if (!response.ok) throw new Error(`无法加载内置皮肤资源「${file}」`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!hasPngHeader(bytes)) throw new Error(`内置皮肤资源「${file}」格式无效`);
      const blob = new Blob([bytes], { type: 'image/png' });
      return [file.toLowerCase(), blob] as const;
    }),
  );
  const files: Record<string, Blob> = Object.create(null);
  for (const [name, blob] of entries) files[name] = blob;
  return {
    id: descriptor.id,
    name: descriptor.name,
    author: descriptor.author,
    importedAt: 0,
    config: {
      ...descriptor.config,
      comboColours: descriptor.config.comboColours.map(colour => [...colour] as [number, number, number]),
      sliderBorder: descriptor.config.sliderBorder ? [...descriptor.config.sliderBorder] as [number, number, number] : undefined,
      sliderBallColour: descriptor.config.sliderBallColour ? [...descriptor.config.sliderBallColour] as [number, number, number] : undefined,
    },
    files,
    warnings: [],
  };
}
