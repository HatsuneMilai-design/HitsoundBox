import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isBuiltinSkinId } from './builtinSkins';
import { SKIN_LIMITS, type ImportedSkin } from './types';

interface SkinDatabase extends DBSchema {
  skins: { key: string; value: ImportedSkin };
  preferences: { key: string; value: string | null };
}

export const SKIN_DATABASE_NAME = 'hitsoundbox-custom-skins-v1';
const SELECTED = 'selected';
const USE_SKIN_SOUNDS = 'use-skin-sounds';
let database: Promise<IDBPDatabase<SkinDatabase>> | undefined;

function db(): Promise<IDBPDatabase<SkinDatabase>> {
  database ??= openDB<SkinDatabase>(SKIN_DATABASE_NAME, 1, {
    upgrade(database) {
      database.createObjectStore('skins', { keyPath: 'id' });
      database.createObjectStore('preferences');
    },
    blocking() { void database?.then(value => value.close()); database = undefined; },
    terminated() { database = undefined; },
  }).catch(error => { database = undefined; throw error; });
  return database;
}

export function skinByteSize(skin: ImportedSkin): number {
  return Object.values(skin.files).reduce((sum, blob) => sum + blob.size, 0);
}

function validateSkin(skin: ImportedSkin): void {
  if (!skin.id || skin.id.length > 128 || !skin.name || skin.name.length > 120 || skin.author.length > 120 || !Number.isFinite(skin.importedAt)) throw new Error('皮肤记录无效');
  if (isBuiltinSkinId(skin.id)) throw new Error('不能覆盖内置皮肤');
  const files = Object.entries(skin.files);
  if (!files.length || files.length > SKIN_LIMITS.maxFiles || files.some(([name, blob]) => !name || name !== name.toLowerCase() || name.startsWith('/') || name.split('/').includes('..') || !(blob instanceof Blob) || blob.size > SKIN_LIMITS.maxFileBytes) || skinByteSize(skin) > SKIN_LIMITS.maxSkinBytes) {
    throw new Error('皮肤资源超过容量限制或文件记录无效');
  }
}

export async function listSkins(): Promise<ImportedSkin[]> {
  const database = await db();
  return (await database.getAll('skins')).sort((a, b) => b.importedAt - a.importedAt || a.id.localeCompare(b.id));
}

/** Capacity checks and optional activation share the same serialized write transaction. */
export async function saveSkin(skin: ImportedSkin, activate = false, assertCurrent?: () => void): Promise<void> {
  validateSkin(skin);
  const database = await db();
  const tx = database.transaction(['skins', 'preferences'], 'readwrite');
  try {
    const store = tx.objectStore('skins');
    const existing = await store.getAll();
    assertCurrent?.();
    const other = existing.filter(value => value.id !== skin.id);
    if (other.length >= SKIN_LIMITS.maxSavedSkins) throw new Error('最多保存 12 个自定义皮肤，请先删除不用的皮肤');
    if (other.reduce((sum, value) => sum + skinByteSize(value), skinByteSize(skin)) > SKIN_LIMITS.maxSavedBytes) throw new Error('自定义皮肤总容量超过 256 MiB，请先删除不用的皮肤');
    await store.put(skin);
    assertCurrent?.();
    if (activate) await tx.objectStore('preferences').put(skin.id, SELECTED);
    assertCurrent?.();
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* May already have failed atomically (e.g. quota). */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export async function deleteSkin(id: string): Promise<void> {
  if (isBuiltinSkinId(id)) throw new Error('内置皮肤不能删除');
  const database = await db();
  const tx = database.transaction(['skins', 'preferences'], 'readwrite');
  try {
    const preferences = tx.objectStore('preferences');
    if (await preferences.get(SELECTED) === id) await preferences.put(null, SELECTED);
    await tx.objectStore('skins').delete(id);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* The browser may already have aborted. */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export async function getSelectedSkinId(): Promise<string | null> {
  const database = await db();
  const tx = database.transaction(['skins', 'preferences'], 'readonly');
  const selected = await tx.objectStore('preferences').get(SELECTED);
  if (selected && isBuiltinSkinId(selected)) {
    await tx.done;
    return selected;
  }
  const exists = selected ? await tx.objectStore('skins').getKey(selected) : undefined;
  await tx.done;
  return exists ? selected! : null;
}

/** Missing preferences keep the existing skin-sound behavior for already saved skins. */
export async function getUseSkinSounds(): Promise<boolean> {
  const database = await db();
  const tx = database.transaction(['preferences'], 'readonly');
  const stored = await tx.objectStore('preferences').get(USE_SKIN_SOUNDS);
  await tx.done;
  return stored !== '0';
}

export async function setUseSkinSounds(enabled: boolean): Promise<void> {
  if (typeof enabled !== 'boolean') throw new Error('皮肤音效设置无效');
  const database = await db();
  const tx = database.transaction(['preferences'], 'readwrite');
  try {
    await tx.objectStore('preferences').put(enabled ? '1' : '0', USE_SKIN_SOUNDS);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* The browser may already have aborted. */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export async function selectSkinId(id: string | null, expectedCurrent?: string | null): Promise<boolean> {
  const database = await db();
  const tx = database.transaction(['skins', 'preferences'], 'readwrite');
  try {
    const preferences = tx.objectStore('preferences');
    if (expectedCurrent !== undefined && (await preferences.get(SELECTED) ?? null) !== expectedCurrent) {
      await tx.done;
      return false;
    }
    if (id !== null && !isBuiltinSkinId(id) && await tx.objectStore('skins').getKey(id) === undefined) throw new Error('所选皮肤已不存在，请重新导入');
    await preferences.put(id, SELECTED);
    await tx.done;
    return true;
  } catch (error) {
    try { tx.abort(); } catch { /* The browser may already have aborted. */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}
