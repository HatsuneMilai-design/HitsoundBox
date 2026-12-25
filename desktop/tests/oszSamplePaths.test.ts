import { strFromU8, strToU8, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { importOsz, unzipOsz } from '@/editor/import/oszImport';
import { sampleArchivePath, samplePathKey } from '@/editor/import/fileNames';
import { buildOsz } from '@/editor/export/oszExport';
import { SampleResolver } from '@/editor/hitsound/sampleResolver';
import { LiveViewerAssetStore } from '@/editor/live/liveViewerAssets';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';

const mapText = [
  'osu file format v14', '[General]', 'AudioFilename:song.mp3', 'Mode:0',
  '[Metadata]', 'Title:Paths', 'Artist:Test', 'Creator:Mapper', 'Version:Hard',
  '[TimingPoints]', '0,500,4,1,1,60,1,0', '[HitObjects]',
  '64,64,1000,1,0,0:0:0:0:a\\KICK.wav', '64,64,2000,1,0,0:0:0:0:b/kick.wav',
].join('\n');

it.each(['', 'mapset/'])('persists, plays and exports distinct same-name samples under %j', async (dir) => {
  const names = [dir + 'a/kick.wav', dir + 'b/kick.wav'];
  const archive = zipSync({ [dir + 'map.osu']: strToU8(mapText), 'song.mp3': new Uint8Array([1]),
    [names[0]]: new Uint8Array([11]), [names[1]]: new Uint8Array([22]) });
  const result = await importOsz(unzipOsz(archive));
  const assets = new ProjectAssetStore(createMemoryBackend());
  const viewer = new LiveViewerAssetStore();
  const urls = new Map<string, string>();
  for (const { filename, bytes } of result.embeddedSampleFiles) {
    const blob = new Blob([bytes.slice()]);
    await assets.saveEmbeddedSample('project', filename, blob);
    viewer.setEmbeddedSample(filename, blob);
    urls.set(samplePathKey(filename), 'blob:sample-' + bytes[0]);
  }
  expect(await assets.listEmbeddedSamples('project')).toEqual(names);
  const resolver = new SampleResolver();
  resolver.setEmbeddedUrlResolver(name => urls.get(samplePathKey(name)) ?? null);
  const refs = result.data.hitObjects.map(o => o.hitSample.rawFilename);
  expect(refs).toEqual(names);
  expect(refs.map(raw => resolver.resolve('normal', 'hitnormal', 0, undefined, raw))).toEqual(['blob:sample-11', 'blob:sample-22']);
  const snap = viewer.snapshot();
  expect(snap.getEmbeddedSample('kick.wav')).toBeNull();
  expect(await snap.getEmbeddedSample(names[0].toUpperCase())?.arrayBuffer()).toEqual(new Uint8Array([11]).buffer);
  expect(await snap.getEmbeddedSample(names[1])?.arrayBuffer()).toEqual(new Uint8Array([22]).buffer);
  const exported = await buildOsz({ beatmap: result.data, sampleMap: {}, audio: result.audio, fetchSample: vi.fn(),
    loadEmbeddedSample: async name => new Uint8Array(await (await assets.loadEmbeddedSample('project', name))!.arrayBuffer()) });
  expect(exported.report.skipped).toEqual([]);
  const entries = unzipOsz(exported.bytes).entries;
  expect(entries[names[0]]).toEqual(new Uint8Array([11]));
  expect(entries[names[1]]).toEqual(new Uint8Array([22]));
  const osu = strFromU8(entries[Object.keys(entries).find(name => name.endsWith('.osu'))!]);
  for (const name of names) expect(osu).toContain('0:0:0:0:' + name);
});

it('rejects unsafe or ambiguous paths before saving or packing sample files', async () => {
  for (const bad of ['../kick.wav', '/kick.wav', 'C:\\kick.wav', 'a/../kick.wav', 'a/NUL.wav', 'a./kick.wav']) {
    expect(() => sampleArchivePath(bad)).toThrow();
  }
  const archive = unzipOsz(zipSync({ 'map.osu': strToU8(mapText), 'song.mp3': new Uint8Array([1]),
    'a/kick.wav': new Uint8Array([11]), 'a/./kick.wav': new Uint8Array([22]) }));
  await expect(importOsz(archive)).rejects.toThrow(/重复/);
});

it.each(['normal-hitnormal.mp3', 'NORMAL-hitnormal.MP3'])('rejects library slot collision with %s before fetching', async filename => {
  const { data, audio } = await importOsz(unzipOsz(zipSync({
    'map.osu': strToU8(mapText.replace('song.mp3', filename)),
    [filename]: Uint8Array.of(1),
  })));
  data.sampleFiles['normal-hitnormal'] = { kind: 'library', entryKey: 'pack|dir/kick.MP3' };
  const fetchSample = vi.fn(async () => Uint8Array.of(2));
  await expect(buildOsz({ beatmap: data, sampleMap: {}, audio, fetchSample })).rejects.toThrow(/音频文件名与谱面音效同名/);
  expect(fetchSample).not.toHaveBeenCalled();
});
