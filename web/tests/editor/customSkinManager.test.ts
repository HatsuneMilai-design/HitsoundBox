import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_SKINS, getBuiltinSkin, OSU_STABLE_SKIN_ID } from '@/editor/skin/builtinSkins';
import { DEFAULT_SKIN_CONFIG, type ImportedSkin } from '@/editor/skin/types';

const fake = vi.hoisted(() => ({
  skins: [] as ImportedSkin[], selected: null as string | null, failSave: false, failSelect: false, useSkinSounds: true, failSoundPreference: false,
  prepare: vi.fn(), saves: vi.fn(), loadBuiltin: vi.fn(),
}));
vi.mock('@/editor/skin/skinStore', () => ({
  listSkins: async () => fake.skins,
  getSelectedSkinId: async () => fake.selected,
  getUseSkinSounds: async () => fake.useSkinSounds,
  setUseSkinSounds: async (enabled: boolean) => {
    if (fake.failSoundPreference) throw new Error('preference save failed');
    fake.useSkinSounds = enabled;
  },
  selectSkinId: async (id: string | null, expectedCurrent?: string | null) => {
    if (expectedCurrent !== undefined && fake.selected !== expectedCurrent) return false;
    if (fake.failSelect) throw new Error('select failed');
    fake.selected = id;
    return true;
  },
  deleteSkin: async (id: string) => { fake.skins = fake.skins.filter(skin => skin.id !== id); if (fake.selected === id) fake.selected = null; },
  saveSkin: async (skin: ImportedSkin, activate: boolean, assertCurrent?: () => void) => {
    fake.saves(skin, activate); assertCurrent?.();
    if (fake.failSave) throw new Error('quota exhausted');
    fake.skins = [skin, ...fake.skins.filter(value => value.id !== skin.id)]; if (activate) fake.selected = skin.id;
  },
}));
vi.mock('@/editor/skin/skinRuntime', () => ({ prepareSkinRuntime: fake.prepare }));
vi.mock('@/editor/skin/builtinSkins', async () => {
  const actual = await vi.importActual<typeof import('@/editor/skin/builtinSkins')>('@/editor/skin/builtinSkins');
  return { ...actual, loadBuiltinSkin: fake.loadBuiltin };
});

function skin(id: string): ImportedSkin { return { id, name: id, author: '', importedAt: 1, config: { ...DEFAULT_SKIN_CONFIG, comboColours: [] }, files: { 'hitcircle.png': new Blob(['x']) }, warnings: [] }; }
function prepared(skin: ImportedSkin) { return { skin, runtime: { renderer: { revision: 1 }, sampleUrl: (bank: string, name: string) => `${skin.id}:${bank}-${name}`, decoded: new Map(), dispose: vi.fn() } }; }

function builtinFiles(id: string): Record<string, Blob> {
  const descriptor = getBuiltinSkin(id)!;
  return Object.fromEntries(descriptor.files.map(file => [file.toLowerCase(), new Blob(['x'])]));
}

beforeEach(() => {
  vi.resetModules(); fake.skins = []; fake.selected = null; fake.failSave = false; fake.failSelect = false; fake.useSkinSounds = true; fake.failSoundPreference = false; fake.saves.mockReset();
  fake.prepare.mockReset().mockImplementation(async (skin: ImportedSkin) => prepared(skin));
  fake.loadBuiltin.mockReset().mockImplementation(async (id: string) => ({ ...skin(id), name: 'osu!stable 默认', author: 'ppy', importedAt: 0, files: builtinFiles(id) }));
});

describe('custom skin manager lifecycle', () => {
  it('publishes the new runtime before notifying and releases the previous runtime after notifying', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('a'));
    const previous = manager.getCustomSkinRuntime()!;
    let notified = false;
    manager.subscribeSkinRuntime((old, next) => {
      expect(old).toBe(previous); expect(manager.getCustomSkinRuntime()).toBe(next);
      expect(old!.dispose).not.toHaveBeenCalled(); notified = true;
    });
    await manager.customSkinActions.install(skin('b'));
    expect(notified).toBe(true); expect(previous.dispose).toHaveBeenCalledOnce();
    expect(manager.getCustomSkinState().selectedId).toBe('b');
  });

  it('keeps the current selection and releases a downloaded skin prepared for storage only', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('a'));
    const previous = manager.getCustomSkinRuntime();
    const downloaded = prepared(skin('download'));
    fake.prepare.mockResolvedValueOnce(downloaded);
    await manager.customSkinActions.install(downloaded.skin, false);
    expect(manager.getCustomSkinRuntime()).toBe(previous);
    expect(manager.getCustomSkinState().selectedId).toBe('a');
    expect(fake.selected).toBe('a'); expect(downloaded.runtime.dispose).toHaveBeenCalledOnce();
    const prepares = fake.prepare.mock.calls.length;
    await manager.customSkinActions.reload();
    expect(fake.prepare).toHaveBeenCalledTimes(prepares);
    expect(manager.getCustomSkinRuntime()).toBe(previous);
  });

  it('does not replace or dispose the current skin when saving the next skin fails', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('a'));
    const previous = manager.getCustomSkinRuntime()!;
    const next = prepared(skin('b')); fake.prepare.mockResolvedValueOnce(next); fake.failSave = true;
    await expect(manager.customSkinActions.install(next.skin)).rejects.toThrow('quota exhausted');
    expect(manager.getCustomSkinRuntime()).toBe(previous); expect(previous.dispose).not.toHaveBeenCalled();
    expect(next.runtime.dispose).toHaveBeenCalledOnce(); expect(manager.getCustomSkinState().error).toContain('quota exhausted');
    expect(manager.getCustomSkinState().busy).toBe(false);
  });

  it('rechecks cloud identity after asynchronous preparation and before persistence', async () => {
    const manager = await import('@/editor/skin/skinManager');
    let currentIdentity = true;
    const next = prepared(skin('cloud'));
    fake.prepare.mockImplementationOnce(async () => { currentIdentity = false; return next; });
    await expect(manager.customSkinActions.install(next.skin, false, () => { if (!currentIdentity) throw new Error('identity changed'); })).rejects.toThrow('identity changed');
    expect(fake.saves).not.toHaveBeenCalled(); expect(next.runtime.dispose).toHaveBeenCalledOnce();
    expect(manager.getCustomSkinRuntime()).toBeNull();
  });

  it('clears the current runtime and saved selection when deleting its local skin', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('a'));
    const previous = manager.getCustomSkinRuntime()!;
    await manager.customSkinActions.remove('a');
    expect(manager.getCustomSkinRuntime()).toBeNull(); expect(previous.dispose).toHaveBeenCalledOnce();
    expect(fake.selected).toBeNull(); expect(manager.getCustomSkinState().skins).toEqual([]);
  });

  it('gates sound URLs while preserving the current artwork, decoded buffers and runtime lifetime', async () => {
    const manager = await import('@/editor/skin/skinManager');
    expect(manager.getCustomSkinState().useSkinSounds).toBe(true);
    await manager.customSkinActions.install(skin('a'));
    const runtime = manager.getCustomSkinRuntime()!;
    runtime.decoded.set('cached', { duration: .01, sampleRate: 48000, numberOfChannels: 1, getChannelData: () => new Float32Array(480) });
    const notices: unknown[] = [];
    manager.subscribeSkinRuntime((old, next) => notices.push([old, next, manager.getSkinSampleUrl('normal', 'hitnormal')]));
    expect(manager.getSkinSampleUrl('normal', 'hitnormal')).toBe('a:normal-hitnormal');
    await manager.customSkinActions.setUseSkinSounds(false);
    expect(manager.getSkinSampleUrl('normal', 'hitnormal')).toBeNull();
    expect(manager.getCustomSkinState().useSkinSounds).toBe(false);
    expect(fake.useSkinSounds).toBe(false);
    expect(manager.getCustomSkinRuntime()).toBe(runtime);
    expect(runtime.decoded.has('cached')).toBe(true);
    expect(runtime.dispose).not.toHaveBeenCalled();
    expect(notices[0]).toEqual([null, runtime, null]);
    await manager.customSkinActions.setUseSkinSounds(true);
    expect(manager.getSkinSampleUrl('normal', 'hitnormal')).toBe('a:normal-hitnormal');
    expect(notices[1]).toEqual([null, runtime, 'a:normal-hitnormal']);
    expect(fake.prepare).toHaveBeenCalledTimes(1);
  });

  it('does not change effective sounds or notify when saving the preference fails', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('a'));
    const listener = vi.fn(); manager.subscribeSkinRuntime(listener);
    fake.failSoundPreference = true;
    await manager.customSkinActions.setUseSkinSounds(false);
    expect(manager.getCustomSkinState().error).toContain('preference save failed');
    expect(manager.getCustomSkinState().useSkinSounds).toBe(true);
    expect(manager.getSkinSampleUrl('normal', 'hitnormal')).toBe('a:normal-hitnormal');
    expect(listener).not.toHaveBeenCalled();
  });

  it('loads a saved disabled preference before notifying that the initial skin is ready', async () => {
    fake.skins = [skin('saved')]; fake.selected = 'saved'; fake.useSkinSounds = false;
    const manager = await import('@/editor/skin/skinManager');
    const listener = vi.fn(() => expect(manager.getSkinSampleUrl('normal', 'hitnormal')).toBeNull());
    manager.subscribeSkinRuntime(listener);
    await manager.initializeCustomSkins();
    expect(manager.getCustomSkinState()).toMatchObject({ selectedId: 'saved', useSkinSounds: false });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('reloads a preference changed elsewhere without recreating the selected runtime', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('a'));
    const runtime = manager.getCustomSkinRuntime()!;
    const listener = vi.fn(); manager.subscribeSkinRuntime(listener);
    fake.useSkinSounds = false;
    await manager.customSkinActions.reload();
    expect(manager.getCustomSkinRuntime()).toBe(runtime);
    expect(manager.getCustomSkinState().useSkinSounds).toBe(false);
    expect(listener).toHaveBeenCalledWith(null, runtime);
    expect(fake.prepare).toHaveBeenCalledTimes(1);
    expect(runtime.dispose).not.toHaveBeenCalled();
  });

  it('selects, preserves across reload, and clears a built-in skin', async () => {
    const { OSU_STABLE_SKIN_ID } = await import('@/editor/skin/builtinSkins');
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.select(OSU_STABLE_SKIN_ID);
    const runtime = manager.getCustomSkinRuntime()!;
    expect(fake.loadBuiltin).toHaveBeenCalledWith(OSU_STABLE_SKIN_ID);
    expect(fake.selected).toBe(OSU_STABLE_SKIN_ID);
    expect(manager.getCustomSkinState().selectedId).toBe(OSU_STABLE_SKIN_ID);
    expect(manager.getCustomSkinState().notice).toContain('osu!stable 默认');
    expect(fake.saves).not.toHaveBeenCalled();

    const prepares = fake.prepare.mock.calls.length;
    await manager.customSkinActions.reload();
    expect(fake.prepare).toHaveBeenCalledTimes(prepares);
    expect(manager.getCustomSkinRuntime()).toBe(runtime);

    await manager.customSkinActions.select(null);
    expect(manager.getCustomSkinRuntime()).toBeNull();
    expect(runtime.dispose).toHaveBeenCalledOnce();
    expect(fake.selected).toBeNull();
  });

  it('restores a persisted built-in skin on initialize and disposes on failed select persist', async () => {
    const { OSU_STABLE_SKIN_ID } = await import('@/editor/skin/builtinSkins');
    fake.selected = OSU_STABLE_SKIN_ID;
    const manager = await import('@/editor/skin/skinManager');
    await manager.initializeCustomSkins();
    expect(fake.loadBuiltin).toHaveBeenCalledWith(OSU_STABLE_SKIN_ID);
    expect(manager.getCustomSkinState().selectedId).toBe(OSU_STABLE_SKIN_ID);
    const initialRuntime = manager.getCustomSkinRuntime()!;

    await manager.customSkinActions.select(null);
    expect(initialRuntime.dispose).toHaveBeenCalledOnce();

    const failedRuntime = prepared({ ...skin(OSU_STABLE_SKIN_ID), files: builtinFiles(OSU_STABLE_SKIN_ID) });
    fake.prepare.mockResolvedValueOnce(failedRuntime);
    fake.failSelect = true;
    await manager.customSkinActions.select(OSU_STABLE_SKIN_ID);
    expect(failedRuntime.runtime.dispose).toHaveBeenCalledOnce();
    expect(manager.getCustomSkinRuntime()).toBeNull();
    expect(manager.getCustomSkinState().error).toContain('select failed');
  });

  it('rejects partial built-in skins and clears persisted selection when restore fails', async () => {
    const partialRuntime = prepared(skin(OSU_STABLE_SKIN_ID));
    fake.prepare.mockResolvedValueOnce(partialRuntime);
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.select(OSU_STABLE_SKIN_ID);
    expect(partialRuntime.runtime.dispose).toHaveBeenCalledOnce();
    expect(manager.getCustomSkinRuntime()).toBeNull();
    expect(manager.getCustomSkinState().selectedId).toBeNull();
    expect(manager.getCustomSkinState().error).toContain('不完整');

    fake.selected = OSU_STABLE_SKIN_ID;
    fake.loadBuiltin.mockRejectedValueOnce(new Error('无法加载内置皮肤资源「hitcircle@2x.png」'));
    await manager.customSkinActions.reload();
    expect(fake.selected).toBeNull();
    expect(manager.getCustomSkinState().selectedId).toBeNull();
    expect(manager.getCustomSkinRuntime()).toBeNull();
    expect(manager.getCustomSkinState().error).toContain('无法加载内置皮肤资源');

    await manager.customSkinActions.reload();
    expect(manager.getCustomSkinRuntime()).toBeNull();
    expect(manager.getCustomSkinState().selectedId).toBeNull();
  });

  it('does not overwrite a newer selection, preserves selectedId on failed reset write, and avoids duplicate notifications', async () => {
    const manager = await import('@/editor/skin/skinManager');
    await manager.customSkinActions.install(skin('imported'));
    const events: Array<[boolean, boolean]> = [];
    manager.subscribeSkinRuntime((old, next) => events.push([Boolean(old), Boolean(next)]));

    fake.selected = OSU_STABLE_SKIN_ID;
    fake.useSkinSounds = false;
    fake.loadBuiltin.mockImplementationOnce(async () => {
      fake.selected = 'imported';
      throw new Error('offline');
    });
    await manager.customSkinActions.reload();
    expect(fake.selected).toBe('imported');
    expect(events).toEqual([[true, false]]);

    fake.selected = OSU_STABLE_SKIN_ID;
    fake.failSelect = true;
    fake.loadBuiltin.mockRejectedValueOnce(new Error('offline'));
    await manager.customSkinActions.reload();
    expect(fake.selected).toBe(OSU_STABLE_SKIN_ID);
    expect(manager.getCustomSkinState().selectedId).toBe(OSU_STABLE_SKIN_ID);
    fake.failSelect = false;
    await manager.customSkinActions.select(null);
    expect(fake.selected).toBeNull();
    expect(manager.getCustomSkinState().selectedId).toBeNull();
  });

  it('defines authentic osu!stable combo colours and slider ball colour and validates PNG headers', async () => {
    const stable = BUILTIN_SKINS[0];
    expect(stable.config.comboColours).toEqual([
      [255, 192, 0],
      [0, 202, 0],
      [18, 124, 255],
      [242, 24, 57],
    ]);
    expect(stable.config.sliderBallColour).toEqual([2, 170, 255]);
    const actual = await vi.importActual<typeof import('@/editor/skin/builtinSkins')>('@/editor/skin/builtinSkins');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    try {
      await expect(actual.loadBuiltinSkin(OSU_STABLE_SKIN_ID)).rejects.toThrow('格式无效');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
