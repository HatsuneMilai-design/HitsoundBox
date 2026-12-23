import { confirmDialog } from '@/components/ui/confirm-dialog';
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: vi.fn(async () => false) }));
import '@/platformAdapter';
import { encodeWav } from '@shared/workshop/pcm';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { TrackPlayer, type AudioBufferLike, type AudioContextLike } from '@/editor/audio/trackPlayer';
import { EditorHistory } from '@/editor/history/history';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { useImportExport, type ImportExportDeps, type OszDifficultyDialog } from '@/editor/useImportExport';
import { planLocalCacheStartup } from '@/editor/persistence/localCache';
import { createProjectFile } from '@/editor/persistence/projectFile';
import * as midi from '@/editor/midi/midiStore';
import { DEFAULT_MIDI_TRACK, addCustomSynthChannel, getActiveMidiChannel } from '@/editor/midi/midiTrack';
import { packHsbProject } from '@/editor/persistence/hsbProjectArchive';
import { audioDebug } from '@/editor/audio/debugAudio';

const text = (name: string, id = 1) => `osu file format v14\n[General]\nMode:0\n[Metadata]\nTitle:Linked\nArtist:Test\nCreator:Mapper\nVersion:${name}\nBeatmapID:${id}\n[Difficulty]\nSliderMultiplier:1.4\nSliderTickRate:1\n[TimingPoints]\n0,500,4,2,1,80,1,0\n[HitObjects]\n256,192,1000,1,0,0:0:0:0:`;
const file = (many = false) => new File([zipSync({ 'a.osu': strToU8(text('A')), ...(many ? { 'b.osu': strToU8(text('B', 2)) } : {}) }).slice()], 'map.osz');
const audioFile = () => new File([zipSync({ 'new.osu': strToU8(text('New').replace('Mode:0', 'Mode:0\nAudioFilename:song.wav')), 'song.wav': new Uint8Array(encodeWav([new Float32Array(32)], 44100)) }).slice()], 'audio.osz');
const buffer = (duration: number): AudioBufferLike => ({ duration, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(16) });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const players: TrackPlayer[] = [];
function setup(decode: (data: ArrayBuffer) => Promise<AudioBufferLike> = async () => buffer(30)) {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const backend = createMemoryBackend(); const projectStore = new EditorProjectStore(backend); const assetStore = new ProjectAssetStore(backend);
  const beatmap = new EditorBeatmap(createEmptyBeatmapData()); const history = new EditorHistory(beatmap);
  const ctx: AudioContextLike = {
    currentTime: 0, state: 'running', destination: {}, resume: async () => {}, decodeAudioData: vi.fn(decode),
    createGain: () => ({ gain: { value: 1, setTargetAtTime: () => {} }, connect: () => {} }),
    createWaveShaper: () => ({ curve: null, oversample: 'none', connect: () => {} }),
    createBufferSource: () => ({ buffer: null, playbackRate: { value: 1, setTargetAtTime: () => {} }, connect: () => {}, disconnect: () => {}, start: () => {}, stop: () => {}, onended: null }),
  };
  let dialog: OszDifficultyDialog | null = null;
  const saveNow = vi.fn(); const applied = vi.fn((data) => { beatmap.replaceData(data); history.clear(); });
  const deps: ImportExportDeps = {
    beatmap, history, player: new TrackPlayer({ context: ctx }), projectStore, assetStore, saveNowRef: { current: saveNow },
    projectIdRef: { current: null }, createdAtRef: { current: null }, sampleMapRef: { current: {} }, difficultySetRef: { current: null }, extraFilesRef: { current: [] },
    setTrackName: vi.fn(), setCurrentProjectId: vi.fn(), setDifficultySet: vi.fn(), setNotice: vi.fn(), setWarningsDialog: vi.fn(),
    setDifficultyDialog: (next) => { dialog = next; }, setImportReport: vi.fn(), setExportReport: vi.fn(), applyBeatmapData: applied,
    clearEmbeddedSamples: vi.fn(), addEmbeddedSample: vi.fn(), setBackgroundBlob: vi.fn(),
  };
  players.push(deps.player);
  let hook!: ReturnType<typeof useImportExport>;
  // SSR 只渲染一次，捕获 hook 的纯操作入口用于注入存储失败/取消，不模拟 React 状态。
  // eslint-disable-next-line react-hooks/globals
  function Harness() { hook = useImportExport(deps); return null; }
  renderToString(createElement(Harness));
  return { hook, deps, ctx, backend, applied, saveNow, projectStore, assetStore, dialog: () => dialog };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
afterEach(() => { for (const player of players.splice(0)) player.dispose(); audioDebug.reset(); vi.unstubAllGlobals(); });

describe('链接 .osz 实际导入确认与本机归属', () => {
  it('成功写资产和本机快照才返回loaded，不调用保存/云上传路径', async () => {
    const s = setup();
    expect(await s.hook.doImportOsz(file())).toBe('loaded');
    expect(s.applied).toHaveBeenCalledOnce(); expect(s.saveNow).not.toHaveBeenCalled();
    const id = s.deps.projectIdRef.current!;
    expect((await s.projectStore.load(id))?.beatmap.metadata.version).toBe('A');
    expect((await s.projectStore.loadSnapshot(id))?.cloudSyncedAt).toBeUndefined();
  });
  it('多难度打开选框时Promise保持未完成，取消不应用谱面且无本机记录', async () => {
    const s = setup(); let finished = false;
    const p = s.hook.doImportOsz(file(true)).then((r) => { finished = true; return r; });
    await settle(); expect(finished).toBe(false); expect(s.dialog()).not.toBeNull();
    s.dialog()!.onCancel(); expect(await p).toBe('cancelled');
    expect(s.applied).not.toHaveBeenCalled(); expect(await s.projectStore.listAll()).toEqual([]);
  });
  it('多难度选中后只导入一次，当前及其他难度全部本机保留', async () => {
    const s = setup(); const p = s.hook.doImportOsz(file(true)); await settle();
    const dialog = s.dialog()!; dialog.onSelect('b.osu'); dialog.onSelect('b.osu');
    expect(await p).toBe('loaded'); expect(s.applied).toHaveBeenCalledOnce();
    const record = (await s.projectStore.listAll())[0]; expect(record.beatmap.metadata.version).toBe('B'); expect(record.difficultySet?.entries).toHaveLength(2);
  });
  it('有难度ID的链接直接打开匹配难度', async () => {
    const s = setup(); const controller = new AbortController();
    expect(await s.hook.doImportOsz(file(true), { signal: controller.signal, isCurrent: () => true, beatmapId: 2 })).toBe('loaded');
    expect(s.dialog()).toBeNull(); expect(s.deps.beatmap.data.metadata.version).toBe('B');
  });
  it('等待选择时批准离开/删除引发abort，返回取消且不应用', async () => {
    const s = setup(); const controller = new AbortController();
    const p = s.hook.doImportOsz(file(true), { signal: controller.signal, isCurrent: () => !controller.signal.aborted, beatmapId: null });
    await settle(); controller.abort(); expect(await p).toBe('cancelled'); expect(s.dialog()).toBeNull(); expect(s.applied).not.toHaveBeenCalled();
  });
  it('快照写失败清掉已落盘的暂存记录，原谱面不变且返回failed可重试', async () => {
    const s = setup();
    const save = s.projectStore.replaceWithAssets.bind(s.projectStore);
    vi.spyOn(s.projectStore, 'replaceWithAssets').mockImplementationOnce(async (...args) => {
      await save(...args);
      throw new Error('磁盘满');
    });
    expect(await s.hook.doImportOsz(file())).toBe('failed'); expect(s.applied).not.toHaveBeenCalled();
    expect(await s.projectStore.listAll()).toEqual([]); expect(s.deps.projectIdRef.current).toBeNull();
  });
  it('确认导入时发生的新编辑不能被旧确认覆盖', async () => {
    const s = setup();
    s.deps.history.markUnsaved();
    const answer = deferred<boolean>();
    vi.mocked(confirmDialog).mockClear().mockReturnValueOnce(answer.promise);
    const pending = s.hook.doImportOsz(file());
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce());
    s.deps.beatmap.setMetadataField('title', '新编辑');
    answer.resolve(true);
    expect(await pending).toBe('cancelled');
    expect(s.applied).not.toHaveBeenCalled();
    expect(await s.projectStore.listAll()).toEqual([]);
  });
  it('用户拒绝替换已有修改返回取消，不落盘新文件', async () => {
    const s = setup(); s.deps.history.markUnsaved();
    expect(await s.hook.doImportOsz(file())).toBe('cancelled'); expect(s.applied).not.toHaveBeenCalled(); expect(await s.projectStore.listAll()).toEqual([]);
  });
  it('资产写入途中离开，等写入落定后清理，避免晚写遗留', async () => {
    const s = setup(); let current = true; const originalSave = s.projectStore.replaceWithAssets.bind(s.projectStore);
    vi.spyOn(s.projectStore, 'replaceWithAssets').mockImplementation(async (...args) => { await settle(); current = false; await originalSave(...args); });
    const archive = new File([zipSync({ 'a.osu': strToU8(text('A')), 'skin.png': new Uint8Array([1]) }).slice()], 'map.osz');
    expect(await s.hook.doImportOsz(archive, { signal: new AbortController().signal, isCurrent: () => current, beatmapId: null })).toBe('cancelled');
    expect(s.applied).not.toHaveBeenCalled(); expect(await s.projectStore.listAll()).toEqual([]); expect(await s.backend.getAssetKeys('extraFiles')).toEqual([]);
  });
  it('解码准备期间保留当前音轨和播放位置，刷新仍只恢复旧文件', async () => {
    const decoded = deferred<AudioBufferLike>(); const s = setup(() => decoded.promise); const oldBuffer = buffer(90);
    s.deps.player.loadBuffer(oldBuffer); s.deps.player.seek(1234); s.deps.projectIdRef.current = 'old';
    await s.projectStore.save({ ...createProjectFile({ beatmap: s.deps.beatmap.data, formatVersion: 14, sampleMap: {}, now: 1 }), id: 'old' });
    const p = s.hook.doImportOsz(audioFile()); await vi.waitFor(() => expect(s.ctx.decodeAudioData).toHaveBeenCalledOnce());
    try {
      expect(s.deps.player.audioBuffer).toBe(oldBuffer); expect(s.deps.player.clock.currentTime).toBe(1234);
      expect(planLocalCacheStartup(await s.projectStore.listAll()).restore?.id).toBe('old');
    } finally { decoded.resolve(buffer(30)); await p; }
  });
  it('解码期间新编辑不会被导入覆盖，新文件和音频不提交', async () => {
    const decoded = deferred<AudioBufferLike>(); const s = setup(() => decoded.promise); const oldBuffer = buffer(90);
    s.deps.player.loadBuffer(oldBuffer); const p = s.hook.doImportOsz(audioFile());
    await vi.waitFor(() => expect(s.ctx.decodeAudioData).toHaveBeenCalledOnce()); s.deps.history.markUnsaved(); decoded.resolve(buffer(30));
    expect(await p).toBe('cancelled'); expect(s.deps.history.dirty).toBe(true); expect(s.applied).not.toHaveBeenCalled();
    expect(s.deps.player.audioBuffer).toBe(oldBuffer); expect(await s.projectStore.listAll()).toEqual([]); expect(await s.backend.getAssetKeys('audio')).toEqual([]);
  });
  it('离开后晚到的解码结果不替换旧音轨、不启动播放、不落盘新文件', async () => {
    const decoded = deferred<AudioBufferLike>(); const s = setup(() => decoded.promise); const oldBuffer = buffer(90); const controller = new AbortController();
    s.deps.player.loadBuffer(oldBuffer); s.deps.player.seek(1234); const installs = vi.spyOn(s.deps.player, 'loadBuffer'); const plays = vi.spyOn(s.deps.player, 'play');
    const p = s.hook.doImportOsz(audioFile(), { signal: controller.signal, isCurrent: () => !controller.signal.aborted, beatmapId: null });
    await vi.waitFor(() => expect(s.ctx.decodeAudioData).toHaveBeenCalledOnce()); controller.abort(); decoded.resolve(buffer(30));
    expect(await p).toBe('cancelled'); expect(s.deps.player.audioBuffer).toBe(oldBuffer); expect(s.deps.player.clock.currentTime).toBe(1234);
    expect(installs).not.toHaveBeenCalled(); expect(plays).not.toHaveBeenCalled(); expect(s.applied).not.toHaveBeenCalled(); expect(await s.projectStore.listAll()).toEqual([]);
  });
  it('新音频解码失败保留旧谱面和音轨，返回failed而不是已加载', async () => {
    const s = setup(async () => { throw new Error('坏音频'); }); const oldBuffer = buffer(90); s.deps.player.loadBuffer(oldBuffer);
    expect(await s.hook.doImportOsz(audioFile())).toBe('failed'); expect(s.deps.player.audioBuffer).toBe(oldBuffer);
    expect(s.applied).not.toHaveBeenCalled(); expect(s.deps.player.playerState).toBe('ready'); expect(await s.projectStore.listAll()).toEqual([]);
  });
  it('本机快照写入期间出现新编辑，撤销暂存记录并保留旧音轨', async () => {
    const s = setup(); const oldBuffer = buffer(90); s.deps.player.loadBuffer(oldBuffer); const originalSave = s.projectStore.replaceWithAssets.bind(s.projectStore);
    vi.spyOn(s.projectStore, 'replaceWithAssets').mockImplementation(async (...args) => { await originalSave(...args); s.deps.history.markUnsaved(); });
    expect(await s.hook.doImportOsz(audioFile())).toBe('cancelled'); expect(s.deps.player.audioBuffer).toBe(oldBuffer); expect(s.applied).not.toHaveBeenCalled();
    expect(await s.projectStore.listAll()).toEqual([]); expect(await s.backend.getAssetKeys('snapshots')).toEqual([]); expect(await s.backend.getAssetKeys('audio')).toEqual([]);
  });
  it('保存记录期间旧模型发生直接修改，也撤销暂存并保留新编辑', async () => {
    const s = setup(); const originalSave = s.projectStore.replaceWithAssets.bind(s.projectStore);
    vi.spyOn(s.projectStore, 'replaceWithAssets').mockImplementation(async (...args) => { await originalSave(...args); s.deps.beatmap.setMetadataField('title', '新编辑'); });
    expect(await s.hook.doImportOsz(file())).toBe('cancelled'); expect(s.deps.beatmap.data.metadata.title).toBe('新编辑'); expect(s.applied).not.toHaveBeenCalled();
    expect(await s.projectStore.listAll()).toEqual([]); expect(await s.backend.getAssetKeys('snapshots')).toEqual([]);
  });
  it('选中难度后在退出动画期间取消，已开始的导入也不会晚到提交', async () => {
    const s = setup(); const written = deferred<void>(); const originalSave = s.projectStore.replaceWithAssets.bind(s.projectStore);
    vi.spyOn(s.projectStore, 'replaceWithAssets').mockImplementation(async (...args) => { await originalSave(...args); await written.promise; });
    const p = s.hook.doImportOsz(file(true)); await settle(); const dialog = s.dialog()!; dialog.onSelect('a.osu');
    await vi.waitFor(() => expect(s.projectStore.replaceWithAssets).toHaveBeenCalledOnce()); dialog.onCancel(); expect(await p).toBe('cancelled');
    written.resolve(); await settle(); expect(s.applied).not.toHaveBeenCalled(); expect(await s.projectStore.listAll()).toEqual([]);
    expect(await s.backend.getAssetKeys('snapshots')).toEqual([]); expect(await s.backend.getAssetKeys('difficulties')).toEqual([]);
  });
});

it('P2-03 discards a stale .osu before committing or deleting scratch MIDI', async () => {
  const s = setup();
  const delay = deferred<string>();
  const file = new File([], 'old.osu');
  vi.spyOn(file, 'text').mockReturnValueOnce(delay.promise);
  const remove = vi.spyOn(midi, 'deleteMidiTrack');
  try {
    const old = s.hook.doImportOsu(file);
    await s.hook.doImportOsu(new File([text('new')], 'new.osu'));
    delay.resolve(text('old'));
    await old;
    expect(remove).toHaveBeenCalledOnce();
    expect(s.deps.beatmap.data.metadata.version).toBe('new');
    expect(s.applied).toHaveBeenCalledOnce();
    expect(s.saveNow).toHaveBeenCalledOnce();
  } finally { remove.mockRestore(); }
});

it('keeps the scratch MIDI track intact when the user declines a bare .osu import', async () => {
  const s = setup();
  const key = midi.midiTrackKey('scratch', 'main')!;
  await midi.saveMidiTrack(key, { ...DEFAULT_MIDI_TRACK, muted: true });
  const before = await midi.loadMidiTrack(key);
  try {
    s.deps.history.markUnsaved();
    vi.mocked(confirmDialog).mockResolvedValueOnce(false);
    await s.hook.doImportOsu(new File([text('new')], 'new.osu'));
    expect(before?.muted).toBe(true);
    expect(await midi.loadMidiTrack(key)).toEqual(before);
    expect(s.applied).not.toHaveBeenCalled();
    expect(s.saveNow).not.toHaveBeenCalled();
  } finally { midi.clearMidiMemoryStore(); }
});

it.each(['second import', 'project replacement'])('late scratch cleanup never reapplies or saves over a %s', async mode => {
  const s = setup();
  const delay = deferred<void>();
  const remove = vi.spyOn(midi, 'deleteMidiTrack').mockReturnValueOnce(delay.promise);
  try {
    const old = s.hook.doImportOsu(new File([text('old')], 'old.osu'));
    await vi.waitFor(() => expect(remove).toHaveBeenCalled());
    expect(s.deps.beatmap.data.metadata.version).toBe('old');
    expect(s.applied).toHaveBeenCalledOnce();
    expect(s.saveNow).not.toHaveBeenCalled();
    if (mode === 'second import') {
      await s.hook.doImportOsu(new File([text('new')], 'new.osu'));
    } else {
      const replacement = createEmptyBeatmapData();
      replacement.metadata.version = 'new';
      s.applied(replacement);
    }
    delay.resolve();
    await old;
    expect(s.deps.beatmap.data.metadata.version).toBe('new');
    expect(s.applied).toHaveBeenCalledTimes(2);
    expect(s.saveNow).toHaveBeenCalledTimes(mode === 'second import' ? 1 : 0);
  } finally { remove.mockRestore(); }
});

it.each(['collision', 'reuse', 'rollback', 'gc-during-import', 'rollback-new'])('P1-02 imports both MIDI difficulties safely on %s', async mode => {
  midi.clearMidiMemoryStore();
  const s = setup();
  const id = 'cs_shared';
  const original = { id, bytes: Uint8Array.of(1, 2), mime: 'audio/wav', name: 'original' };
  if (mode !== 'rollback-new') await midi.saveCustomMidiSample(original);
  const track = addCustomSynthChannel(DEFAULT_MIDI_TRACK, { id, source: 'local', rootNote: 62, name: 'incoming' });
  const bytes = mode === 'collision' ? Uint8Array.of(1, 3) : original.bytes;
  const packed = await packHsbProject({
    project: createProjectFile({ beatmap: s.deps.beatmap.data, formatVersion: 14, sampleMap: {} }),
    midiTracks: { main: track, hard: track },
    customMidiSamples: [{ id, bytes, mime: 'audio/wav', filename: 'incoming' }],
    audio: null, background: null, backgroundFiles: [], embeddedSamples: [], extraFiles: [], difficulties: [],
  });
  if (mode === 'gc-during-import') {
    const replace = s.projectStore.replaceWithAssets.bind(s.projectStore);
    vi.spyOn(s.projectStore, 'replaceWithAssets').mockImplementation(async (...args) => {
      await midi.pruneUnreferencedCustomMidiSamples();
      return replace(...args);
    });
  }
  const save = vi.spyOn(midi, 'saveMidiTrack');
  if (mode.startsWith('rollback')) save.mockRejectedValueOnce(new Error('disk full'));
  try {
    const result = await s.hook.doImportHsb(new File([packed.slice()], 'map.hsb'));
    expect(result).toBe(mode.startsWith('rollback') ? 'failed' : 'loaded');
    if (mode === 'rollback-new') {
      expect(await midi.loadCustomMidiSample(id)).toBeNull();
      return;
    }
    expect(await midi.loadCustomMidiSample(id)).toEqual(original);
    if (mode === 'rollback') return;
    const ids = await Promise.all(['main', 'hard'].map(async diff => {
      const stored = await midi.loadMidiTrack(midi.midiTrackKey(s.deps.projectIdRef.current, diff)!);
      return getActiveMidiChannel(stored!)!.customSample!.id;
    }));
    expect(ids[0]).toMatch(/^cs_/);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0] === id).toBe(mode !== 'collision');
    expect((await midi.loadCustomMidiSample(ids[0]))!.bytes).toEqual(bytes);
  } finally { save.mockRestore(); midi.clearMidiMemoryStore(); }
});
