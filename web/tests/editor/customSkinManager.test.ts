import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SKIN_CONFIG, type ImportedSkin } from '@/editor/skin/types';

const fake = vi.hoisted(() => ({
  skins: [] as ImportedSkin[], selected: null as string | null, failSave: false, useSkinSounds: true, failSoundPreference: false,
  prepare: vi.fn(), saves: vi.fn(),
}));
vi.mock('@/editor/skin/skinStore', () => ({
  listSkins: async () => fake.skins,
  getSelectedSkinId: async () => fake.selected,
  getUseSkinSounds: async () => fake.useSkinSounds,
  setUseSkinSounds: async (enabled: boolean) => {
    if (fake.failSoundPreference) throw new Error('preference save failed');
    fake.useSkinSounds = enabled;
  },
  selectSkinId: async (id: string | null) => { fake.selected = id; },
  deleteSkin: async (id: string) => { fake.skins = fake.skins.filter(skin => skin.id !== id); if (fake.selected === id) fake.selected = null; },
  saveSkin: async (skin: ImportedSkin, activate: boolean, assertCurrent?: () => void) => {
    fake.saves(skin, activate); assertCurrent?.();
    if (fake.failSave) throw new Error('quota exhausted');
    fake.skins = [skin, ...fake.skins.filter(value => value.id !== skin.id)]; if (activate) fake.selected = skin.id;
  },
}));
vi.mock('@/editor/skin/skinRuntime', () => ({ prepareSkinRuntime: fake.prepare }));

function skin(id: string): ImportedSkin { return { id, name: id, author: '', importedAt: 1, config: { ...DEFAULT_SKIN_CONFIG, comboColours: [] }, files: { 'hitcircle.png': new Blob(['x']) }, warnings: [] }; }
function prepared(skin: ImportedSkin) { return { skin, runtime: { renderer: { revision: 1 }, sampleUrl: (bank: string, name: string) => `${skin.id}:${bank}-${name}`, decoded: new Map(), dispose: vi.fn() } }; }

beforeEach(() => {
  vi.resetModules(); fake.skins = []; fake.selected = null; fake.failSave = false; fake.useSkinSounds = true; fake.failSoundPreference = false; fake.saves.mockReset();
  fake.prepare.mockReset().mockImplementation(async (skin: ImportedSkin) => prepared(skin));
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
});
