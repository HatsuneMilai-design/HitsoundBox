export const MAX_COMPOSITE_SAMPLE_LAYERS = 8;
export const COMBINE_DWELL_MS = 420;

export interface SampleLayerEmbedded { kind: 'embedded'; filename: string }
export interface SampleLayerLibrary { kind: 'library'; entryKey: string }
export interface SampleLayerDefault { kind: 'default'; bank: 'normal' | 'soft' | 'drum'; name: string }
export type SampleLayer = SampleLayerEmbedded | SampleLayerLibrary | SampleLayerDefault;
export type SampleSourceLike = SampleLayer | { kind: 'composite'; layers: SampleLayer[] };

export function layersOfSampleSource(source: SampleSourceLike): SampleLayer[] {
  return source.kind === 'composite' ? source.layers : [source];
}

export function normalizeSampleSource(layers: readonly SampleLayer[]): SampleSourceLike | null {
  if (!layers.length) return null;
  const copy = layers.slice(0, MAX_COMPOSITE_SAMPLE_LAYERS).map(layer => ({ ...layer }));
  return copy.length === 1 ? copy[0] : { kind: 'composite', layers: copy };
}

export function combineSampleSources(existing: SampleSourceLike, incoming: SampleSourceLike): {
  source: SampleSourceLike; truncated: boolean;
} {
  const layers = [...layersOfSampleSource(existing), ...layersOfSampleSource(incoming)];
  const source = normalizeSampleSource(layers);
  if (!source) throw new Error('组合音效没有可用层');
  return { source, truncated: layers.length > MAX_COMPOSITE_SAMPLE_LAYERS };
}

export function removeCompositeLayer(source: SampleSourceLike, layerIndex: number): SampleSourceLike | null {
  return normalizeSampleSource(layersOfSampleSource(source).filter((_, index) => index !== layerIndex));
}

export function sampleLayerLabel(layer: SampleLayer): string {
  switch (layer.kind) {
    case 'embedded': return layer.filename;
    case 'library': return layer.entryKey.slice(layer.entryKey.indexOf('|') + 1).split('/').pop() || layer.entryKey;
    case 'default': return layer.bank + '-' + layer.name;
  }
}

export function collectEmbeddedFilenames(source: SampleSourceLike): string[] {
  return layersOfSampleSource(source).flatMap(layer => layer.kind === 'embedded' ? [layer.filename] : []);
}

export function collectLibraryEntryKeys(source: SampleSourceLike): string[] {
  return layersOfSampleSource(source).flatMap(layer => layer.kind === 'library' ? [layer.entryKey] : []);
}

function sameLayer(a: SampleLayer, b: SampleLayer): boolean {
  switch (a.kind) {
    case 'embedded': return b.kind === 'embedded' && a.filename === b.filename;
    case 'library': return b.kind === 'library' && a.entryKey === b.entryKey;
    case 'default': return b.kind === 'default' && a.bank === b.bank && a.name === b.name;
  }
}

export function sameSampleSource(a: SampleSourceLike | null | undefined, b: SampleSourceLike | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (a.kind === 'composite') {
    return b.kind === 'composite' && a.layers.length === b.layers.length &&
      a.layers.every((layer, i) => sameLayer(layer, b.layers[i]));
  }
  return b.kind !== 'composite' && sameLayer(a, b);
}
