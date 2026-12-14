import { createEmptyBeatmapData } from '../../src/editor/beatmap/types';
import type { CloudManifest } from '../../src/editor/cloud/cloudBundle';

/** 接口测试使用真实最小云端格式；标签令各版本内容哈希不同。 */
export function editorManifestFixture(name = '正常谱面'): CloudManifest {
  return {
    v: 1,
    project: { id: 'source', version: 1, name, beatmap: createEmptyBeatmapData(), formatVersion: 14,
      sampleMap: {}, audioRef: null, embeddedSamples: [], difficultySet: null, createdAt: 1 },
    audio: null, background: null, backgroundFiles: [], embeddedSamples: [], difficulties: [],
  };
}

export function editorManifestBytes(name = '正常谱面'): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(editorManifestFixture(name)));
}
