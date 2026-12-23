import { samplePathKey } from '../import/fileNames';
import { sha256Blob } from './liveApi';
import { LIVE_DOWNLOAD_CONCURRENCY } from './liveAssetTransfer';
import { parseLiveStoredDifficulty } from './liveDifficulty';
import { downloadAndUnpackMirrorBeatmap, extractMirrorSnapshotAssets, loadDifficultyFromMirrorArchive } from './liveMirror';
import type { LiveLocalAssetsInput } from './liveSession';
import { LiveViewerAssetStore } from './liveViewerAssets';
import { LIVE_MAX_DIFFICULTY_BLOB_BYTES, type LiveAssetRef, type LiveMapSnapshot } from './protocol';

/** Stage verified bytes separately. No viewer callback or write to the open project is safe yet. */
export async function prepareHostRejoinAssets(
  snapshot: LiveMapSnapshot, signal: AbortSignal, fetchVerified: (ref: LiveAssetRef) => Promise<Blob>,
): Promise<LiveLocalAssetsInput> {
  const { assets, difficultySet } = snapshot;
  const media = new LiveViewerAssetStore();
  const backgrounds = new Map<string, { filename: string; blob: Blob }>();
  const difficulties = new Map<string, { id: string; filename: string; blob: Blob }>();
  const jobs: Array<() => Promise<void>> = [];
  const { audio, background, mirrorSetId, mirrorHashes } = assets;
  if (audio) jobs.push(async () => {
    const blob = await fetchVerified(audio);
    media.setAudio(audio.filename, await blob.arrayBuffer(), audio.sha256);
  });
  if (background) jobs.push(async () => {
    media.setBackground(background.filename, await fetchVerified(background), background.sha256);
  });
  for (const ref of Object.values(assets.embeddedSamples)) jobs.push(async () => {
    media.setEmbeddedSample(ref.filename, await fetchVerified(ref), ref.sha256);
  });
  for (const ref of Object.values(assets.backgroundFiles ?? {})) jobs.push(async () => {
    backgrounds.set(samplePathKey(ref.filename), { filename: ref.filename, blob: await fetchVerified(ref) });
  });
  for (const [id, ref] of Object.entries(assets.difficulties ?? {})) jobs.push(async () => {
    const blob = await fetchVerified(ref);
    if (blob.size > LIVE_MAX_DIFFICULTY_BLOB_BYTES || parseLiveStoredDifficulty(await blob.text()).kind !== 'beatmap') {
      throw new Error('房间难度数据无效');
    }
    difficulties.set(id, { id, filename: ref.filename, blob });
  });
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs.length, LIVE_DOWNLOAD_CONCURRENCY) }, async () => {
    while (next < jobs.length) {
      signal.throwIfAborted();
      await jobs[next++]();
    }
  }));

  const siblings = difficultySet?.entries.filter(d => d.mode === 0 && d.id !== difficultySet.currentId) ?? [];
  const mirrorSamples = new Set<string>();
  const needsMirror = !audio && snapshot.beatmap.general.audioFilename ||
    !background && snapshot.beatmap.events.background || siblings.some(d => !difficulties.has(d.id)) ||
    Object.keys(mirrorHashes ?? {}).some(k => k.startsWith('sample:') && !assets.embeddedSamples[k.slice(7)]) ||
    media.getMissingAssets(assets, snapshot.beatmap).length;
  if (mirrorSetId && needsMirror) {
    const archive = await downloadAndUnpackMirrorBeatmap(mirrorSetId, { signal });
    signal.throwIfAborted();
    const mirror = extractMirrorSnapshotAssets(archive, snapshot);
    const digest = async (key: string, bytes: ArrayBuffer | Blob) => {
      signal.throwIfAborted();
      const sha = await sha256Blob(bytes);
      if (mirrorHashes && mirrorHashes[key] !== sha) throw new Error('房间镜像资源校验失败');
      return sha;
    };
    if (!audio && mirror.audio && snapshot.beatmap.general.audioFilename) {
      media.setAudio(mirror.audio.filename, mirror.audio.buffer, await digest('audio', mirror.audio.buffer));
    }
    if (!background && mirror.background && snapshot.beatmap.events.background) {
      media.setBackground(mirror.background.filename, mirror.background.blob, await digest('background', mirror.background.blob));
    }
    for (const { filename, blob } of mirror.embeddedSamples) {
      const key = filename.toLowerCase();
      if (assets.embeddedSamples[key] || (mirrorHashes && !mirrorHashes['sample:' + key])) continue;
      media.setEmbeddedSample(filename, blob, await digest('sample:' + key, blob));
      mirrorSamples.add(key);
    }
    for (const { id, filename } of siblings) {
      const entry = mirror.difficultyEntryById.get(id);
      if (!entry || difficulties.has(id)) continue;
      const { stored, backgroundBlob } = loadDifficultyFromMirrorArchive(archive, entry, snapshot.beatmap);
      difficulties.set(id, { id, filename, blob: new Blob([JSON.stringify(stored)], { type: 'application/json' }) });
      const bg = stored.beatmap.events.background;
      if (bg && backgroundBlob && !backgrounds.has(samplePathKey(bg))) {
        backgrounds.set(samplePathKey(bg), { filename: bg, blob: backgroundBlob });
      }
    }
  }
  signal.throwIfAborted();
  const missing = media.getMissingAssets(assets, snapshot.beatmap);
  for (const entry of siblings) if (!difficulties.has(entry.id)) missing.push('难度 ' + entry.version);
  for (const key of Object.keys(mirrorHashes ?? {})) {
    if (key.startsWith('sample:') && !media.getExactEmbeddedSample(key.slice(7))) missing.push('样本 ' + key.slice(7));
  }
  if (missing.length) throw new Error('直播资源尚未就绪，缺少' + missing.join('、'));
  return {
    audio: media.getAudio(), background: media.getBackground(), embeddedSamples: media.listEmbeddedSamples(),
    difficulties: [...difficulties.values()], backgroundFiles: [...backgrounds.values()],
    mirrorSetId, mirrorVerified: !!mirrorSetId && !!needsMirror, mirrorSampleNames: mirrorSamples,
  };
}
