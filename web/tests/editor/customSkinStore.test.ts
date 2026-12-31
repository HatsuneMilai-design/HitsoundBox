import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SKIN_CONFIG, SKIN_LIMITS, type ImportedSkin } from '@/editor/skin/types';

const fake = vi.hoisted(() => ({
  skins: new Map<string, ImportedSkin>(), preferences: new Map<string, string | null>(),
  transactions: [] as { names: string[]; mode: string }[], failPreferencePut: false, aborted: 0,
}));

vi.mock('idb', () => ({
  openDB: vi.fn(async () => ({
    getAll: async () => [...fake.skins.values()],
    transaction(names: string[], mode: string) {
      fake.transactions.push({ names, mode });
      const beforeSkins = new Map(fake.skins), beforePreferences = new Map(fake.preferences);
      return {
        done: Promise.resolve(),
        abort() { fake.aborted++; fake.skins = beforeSkins; fake.preferences = beforePreferences; },
        objectStore(name: string) {
          return name === 'skins' ? {
            getAll: async () => [...fake.skins.values()],
            getKey: async (id: string) => fake.skins.has(id) ? id : undefined,
            put: async (skin: ImportedSkin) => { fake.skins.set(skin.id, skin); },
            delete: async (id: string) => { fake.skins.delete(id); },
          } : {
            get: async (key: string) => fake.preferences.get(key),
            put: async (value: string | null, key: string) => {
              if (fake.failPreferencePut) throw new Error('quota failure');
              fake.preferences.set(key, value);
            },
          };
        },
      };
    },
  })),
}));

import { OSU_STABLE_SKIN_ID } from '@/editor/skin/builtinSkins';
import { deleteSkin, getSelectedSkinId, getUseSkinSounds, listSkins, saveSkin, selectSkinId, setUseSkinSounds } from '@/editor/skin/skinStore';

function skin(id: string, importedAt = 1): ImportedSkin {
  return { id, name: id, author: '', importedAt, config: { ...DEFAULT_SKIN_CONFIG, comboColours: [] }, files: { 'hitcircle.png': new Blob(['a']) }, warnings: [] };
}

beforeEach(() => {
  fake.skins.clear(); fake.preferences.clear(); fake.transactions.length = 0;
  fake.failPreferencePut = false; fake.aborted = 0;
});

describe('custom skin local storage (transaction stub)', () => {
  it('saves, selects, lists newest first and replaces an existing skin', async () => {
    await saveSkin(skin('old', 1));
    expect(await getSelectedSkinId()).toBeNull();
    await saveSkin(skin('new', 2), true);
    expect(await getSelectedSkinId()).toBe('new');
    expect((await listSkins()).map(value => value.id)).toEqual(['new', 'old']);
    await saveSkin({ ...skin('old', 3), name: 'replacement' });
    expect((await listSkins())[0].name).toBe('replacement');
    expect(fake.transactions).toContainEqual({ names: ['skins', 'preferences'], mode: 'readwrite' });
  });

  it('deletes the selected skin and clears the selection in one transaction', async () => {
    await saveSkin(skin('first'), true);
    await saveSkin(skin('second'));
    await deleteSkin('second');
    expect(await getSelectedSkinId()).toBe('first');
    await deleteSkin('first');
    expect(await listSkins()).toEqual([]);
    expect(await getSelectedSkinId()).toBeNull();
    expect(fake.preferences.get('selected')).toBeNull();
  });

  it('rejects selection of a missing skin and supports returning to default', async () => {
    await saveSkin(skin('a'), true);
    await expect(selectSkinId('missing')).rejects.toThrow('已不存在');
    expect(await getSelectedSkinId()).toBe('a');
    await selectSkinId(null);
    expect(await getSelectedSkinId()).toBeNull();
    fake.preferences.set('selected', 'stale');
    expect(await getSelectedSkinId()).toBeNull();
  });

  it('rolls back a saved skin if activating it fails', async () => {
    await saveSkin(skin('old'), true);
    fake.failPreferencePut = true;
    await expect(saveSkin(skin('new'), true)).rejects.toThrow('quota failure');
    expect(fake.skins.has('new')).toBe(false);
    expect(fake.preferences.get('selected')).toBe('old');
    expect(fake.aborted).toBe(1);
  });

  it('enforces count and byte quotas while allowing replacement at capacity', async () => {
    for (let index = 0; index < SKIN_LIMITS.maxSavedSkins; index++) await saveSkin(skin(String(index)));
    await expect(saveSkin(skin('extra'))).rejects.toThrow('12');
    await saveSkin(skin('0'));
    fake.skins.clear();
    for (let index = 0; index < 4; index++) {
      const value = skin(String(index));
      Object.defineProperty(value.files['hitcircle.png'], 'size', { value: SKIN_LIMITS.maxSkinBytes });
      fake.skins.set(value.id, value);
    }
    await expect(saveSkin(skin('extra'))).rejects.toThrow('256 MiB');
    expect(fake.skins.has('extra')).toBe(false);
  });

  it('rejects invalid records before opening a write transaction', async () => {
    await expect(saveSkin({ ...skin('x'), files: {} })).rejects.toThrow('资源');
    await expect(saveSkin({ ...skin('x'), files: { '../hitcircle.png': new Blob(['x']) } })).rejects.toThrow('记录无效');
    expect(fake.transactions).toEqual([]);
  });

  it('rolls back a cloud download if account identity changes during the write transaction', async () => {
    let checks = 0;
    await expect(saveSkin(skin('download'), false, () => { if (++checks === 2) throw new Error('identity changed'); })).rejects.toThrow('identity changed');
    expect(fake.skins.has('download')).toBe(false);
    expect(fake.aborted).toBe(1);
  });

  it('defaults skin sounds on and persists the preference independently from skin selection', async () => {
    expect(await getUseSkinSounds()).toBe(true);
    await saveSkin(skin('a'), true);
    await setUseSkinSounds(false);
    expect(await getUseSkinSounds()).toBe(false);
    expect(fake.preferences.get('use-skin-sounds')).toBe('0');
    expect(await getSelectedSkinId()).toBe('a');
    await deleteSkin('a');
    expect(await getUseSkinSounds()).toBe(false);
    await setUseSkinSounds(true);
    expect(await getUseSkinSounds()).toBe(true);
    expect(fake.preferences.get('use-skin-sounds')).toBe('1');
    fake.preferences.set('use-skin-sounds', 'corrupted');
    expect(await getUseSkinSounds()).toBe(true);
  });

  it('preserves the prior sound preference if persistence fails', async () => {
    await setUseSkinSounds(false);
    fake.failPreferencePut = true;
    await expect(setUseSkinSounds(true)).rejects.toThrow('quota failure');
    expect(await getUseSkinSounds()).toBe(false);
    expect(fake.aborted).toBe(1);
  });

  it('allows selecting and reading a built-in skin id without storing it in skins or counting toward custom limits', async () => {
    await selectSkinId(OSU_STABLE_SKIN_ID);
    expect(await getSelectedSkinId()).toBe(OSU_STABLE_SKIN_ID);
    expect(await listSkins()).toEqual([]);
    await expect(saveSkin(skin(OSU_STABLE_SKIN_ID))).rejects.toThrow('不能覆盖内置皮肤');
    await expect(deleteSkin(OSU_STABLE_SKIN_ID)).rejects.toThrow('内置皮肤不能删除');
    expect(await getSelectedSkinId()).toBe(OSU_STABLE_SKIN_ID);
    for (let index = 0; index < SKIN_LIMITS.maxSavedSkins; index++) await saveSkin(skin(String(index)));
    expect(await getSelectedSkinId()).toBe(OSU_STABLE_SKIN_ID);
    expect(await listSkins()).toHaveLength(SKIN_LIMITS.maxSavedSkins);
    expect(await selectSkinId(null, 'other')).toBe(false);
    expect(await getSelectedSkinId()).toBe(OSU_STABLE_SKIN_ID);
    expect(await selectSkinId(null, OSU_STABLE_SKIN_ID)).toBe(true);
    expect(await getSelectedSkinId()).toBeNull();
  });
});
