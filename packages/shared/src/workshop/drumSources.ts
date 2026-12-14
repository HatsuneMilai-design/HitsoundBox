import { INSTRUMENT_SOURCES, type InstrumentPackId } from './instrumentSources';

export const DRUM_SOURCES = [
  { id: 'black-pearl', name: 'Black Pearl', author: 'Glen MacArthur / AVL Drumkits', license: 'CC-BY-SA-3.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/', localLicense: '/samples/drums/cc-by-sa-3.0.txt', website: 'https://www.bandshed.net/avldrumkits/', archive: 'https://www.bandshed.net/sounds/AVLDrumkits_SFZ/BLACK_PEARL_2023_repack.zip', count: 128, description: 'Pearl 鼓组、军鼓、踩镲、通鼓、镲片与打击乐' },
  { id: 'red-zeppelin', name: 'Red Zeppelin', author: 'Glen MacArthur / AVL Drumkits', license: 'CC-BY-SA-3.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/', localLicense: '/samples/drums/cc-by-sa-3.0.txt', website: 'https://www.bandshed.net/avldrumkits/', archive: 'https://www.bandshed.net/sounds/AVLDrumkits_SFZ/RED_ZEPPELIN_2023_repack.zip', count: 128, description: 'Ludwig 鼓组与多种镲片，含不同敲击力度' },
  { id: 'gogodze', name: 'Gogodze Phu Vol II', author: 'Karoryfer Lecolds / Karoryfer Samples', license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', localLicense: '/samples/drums/cc0-1.0.txt', website: 'https://shop.karoryfer.com/pages/free-gogodze-phu-vol-ii', archive: 'https://github.com/sfzinstruments/karoryfer.gogodze-phu-vol-ii/releases/download/v1.001/Karoryfer_Gogodze_Phu_vol_II.v1.001.zip', count: 1701, description: '复古闷鼓、七个麦克风视角，含底鼓、军鼓、通鼓和踩镲' },
] as const;
export type DrumPackId = typeof DRUM_SOURCES[number]['id'];
export const BUILTIN_SOURCES = [...DRUM_SOURCES, ...INSTRUMENT_SOURCES] as const;
// 沿用既有内置采样的drum判别值，旧草稿／工程与来源声明不迁移；新乐器另有目录。
export type SampleOrigin = { kind: 'drum'; packId: DrumPackId | InstrumentPackId; file: string; rootNote?: number } | { kind: 'library'; name: string; key: string };
export function parseSampleOrigin(value: unknown): SampleOrigin | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.kind === 'drum' && BUILTIN_SOURCES.some(source => source.id === v.packId) && typeof v.file === 'string' && v.file.length <= 256 && /^[a-zA-Z0-9_./ #()-]+\.wav$/.test(v.file) && !v.file.startsWith('/') && !v.file.split('/').some(part => !part || part === '.' || part === '..')) {
    if (v.rootNote !== undefined && (typeof v.rootNote !== 'number' || !Number.isInteger(v.rootNote) || v.rootNote < 0 || v.rootNote > 127)) return null;
    return { kind: 'drum', packId: v.packId as DrumPackId | InstrumentPackId, file: v.file, ...(v.rootNote !== undefined ? { rootNote: v.rootNote as number } : {}) };
  }
  if (v.kind === 'library' && typeof v.name === 'string' && v.name.length <= 256 && typeof v.key === 'string' && v.key.length <= 2048) return { kind: 'library', name: v.name, key: v.key };
  return null;
}
export function drumAttribution(origin: SampleOrigin | null | undefined): string | null {
  if (!origin || origin.kind !== 'drum') return null;
  const source = BUILTIN_SOURCES.find(item => item.id === origin.packId)!;
  return `Source: ${source.name} / ${origin.file}; Author: ${source.author}; ${source.website}; License: ${source.license}, ${source.licenseUrl}; Modified with osu! Sound Library audio workshop. ${source.license === 'CC-BY-SA-3.0' ? 'Adapted sample distributed under CC-BY-SA-3.0.' : 'Original sample made available under CC0-1.0.'}`;
}
export function sampleWavInfo(origin: SampleOrigin | null | undefined): Partial<Record<'IART' | 'ICOP' | 'ICMT', string>> | undefined {
  const credit = drumAttribution(origin);
  if (!credit || origin?.kind !== 'drum') return undefined;
  const source = BUILTIN_SOURCES.find(item => item.id === origin.packId)!;
  // CC0说明原素材授权，不擅自替用户把后续创作也重新授权为CC0。
  return { IART: source.author, ICOP: `${source.license === 'CC0-1.0' ? 'Original sample: ' : ''}${source.license} ${source.licenseUrl}`, ICMT: credit };
}
export const drumSampleUrl = (origin: Extract<SampleOrigin, {kind: 'drum'}>): string => `/samples/${INSTRUMENT_SOURCES.some(source => source.id === origin.packId) ? 'instruments' : 'drums'}/${origin.packId}/${origin.file.split('/').map(encodeURIComponent).join('/')}`;
