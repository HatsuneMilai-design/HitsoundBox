import { getBuiltinSkin, loadBuiltinSkin } from './builtinSkins';
import { importSkin } from './skinImport';
import { prepareSkinRuntime, type CustomSkinRuntime } from './skinRuntime';
import { deleteSkin, getSelectedSkinId, getUseSkinSounds, listSkins, saveSkin, selectSkinId, setUseSkinSounds as persistUseSkinSounds } from './skinStore';
import type { ImportedSkin } from './types';

export interface CustomSkinState {
  skins: ImportedSkin[];
  selectedId: string | null;
  useSkinSounds: boolean;
  loading: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

let state: CustomSkinState = { skins: [], selectedId: null, useSkinSounds: true, loading: true, busy: false, error: null, notice: null };
let current: CustomSkinRuntime | null = null;
let currentSignature: string | null = null;
let initialized = false;
let pending: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();
const runtimeListeners = new Set<(old: CustomSkinRuntime | null, next: CustomSkinRuntime | null) => void>();

export function getCustomSkinRuntime(): CustomSkinRuntime | null { return current; }
export function getSkinSampleUrl(bank: string, name: string): string | null { return state.useSkinSounds ? current?.sampleUrl(bank, name) ?? null : null; }
export function getCustomSkinState(): CustomSkinState { return state; }
export function subscribeCustomSkinState(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }
export function subscribeSkinRuntime(listener: (old: CustomSkinRuntime | null, next: CustomSkinRuntime | null) => void): () => void { runtimeListeners.add(listener); return () => runtimeListeners.delete(listener); }

function update(patch: Partial<CustomSkinState>): void { state = { ...state, ...patch }; for (const listener of listeners) listener(); }

function activate(next: CustomSkinRuntime | null): void {
  const old = current;
  if (old === next) return;
  current = next;
  try { for (const listener of runtimeListeners) listener(old, next); }
  finally { old?.dispose(); }
}

/** A sound preference changes URLs, while artwork and decoded buffers remain alive. */
function notifySoundPreference(): void {
  for (const listener of runtimeListeners) listener(null, current);
}

function signature(skin: ImportedSkin): string {
  return JSON.stringify([skin.id, skin.importedAt, skin.config, Object.entries(skin.files).map(([path, blob]) => [path, blob.size, blob.type]).sort()]);
}

/** Serialize local mutations, including initialization, so old loads cannot win a later choice. */
function operation(task: () => Promise<void>, loading = false, rethrow = false): Promise<void> {
  const run = async () => {
    update({ busy: true, error: null, notice: null, ...(loading ? { loading: true } : {}) });
    try { await task(); }
    catch (error) { update({ error: error instanceof Error ? error.message : '皮肤操作失败，请重试' }); if (rethrow) throw error; }
    finally { update({ busy: false, loading: false }); }
  };
  const result = pending.then(run, run);
  pending = result.catch(() => undefined);
  return result;
}

async function prepareBuiltinSkin(id: string): Promise<Awaited<ReturnType<typeof prepareSkinRuntime>>> {
  const descriptor = getBuiltinSkin(id);
  if (!descriptor) throw new Error('内置皮肤不存在');
  const prepared = await prepareSkinRuntime(await loadBuiltinSkin(id));
  if (Object.keys(prepared.skin.files).length !== descriptor.files.length) {
    prepared.runtime.dispose();
    throw new Error('内置皮肤资源不完整，请重试');
  }
  return prepared;
}

async function readSaved(): Promise<void> {
  const [skins, selectedId, useSkinSounds] = await Promise.all([listSkins(), getSelectedSkinId(), getUseSkinSounds()]);
  const soundPreferenceChanged = state.useSkinSounds !== useSkinSounds;
  update({ skins, useSkinSounds });
  const selected = skins.find(skin => skin.id === selectedId);
  if (selected) {
    if (current && state.selectedId === selectedId && currentSignature === signature(selected)) {
      if (soundPreferenceChanged) notifySoundPreference();
      return;
    }
    let prepared: Awaited<ReturnType<typeof prepareSkinRuntime>>;
    try { prepared = await prepareSkinRuntime(selected); }
    catch (error) { if (soundPreferenceChanged) notifySoundPreference(); throw error; }
    activate(prepared.runtime);
    currentSignature = signature(prepared.skin);
    update({ skins: skins.map(skin => skin.id === selectedId ? prepared.skin : skin), selectedId });
  } else if (selectedId && getBuiltinSkin(selectedId)) {
    const builtinSignature = `builtin:${selectedId}`;
    if (current && state.selectedId === selectedId && currentSignature === builtinSignature) {
      if (soundPreferenceChanged) notifySoundPreference();
      return;
    }
    let prepared: Awaited<ReturnType<typeof prepareSkinRuntime>>;
    try { prepared = await prepareBuiltinSkin(selectedId); }
    catch (error) {
      const hadRuntime = current !== null;
      let persistFailed = false;
      try { await selectSkinId(null, selectedId); }
      catch { persistFailed = true; }
      activate(null);
      currentSignature = null;
      update({ skins, selectedId: persistFailed ? selectedId : null });
      if (soundPreferenceChanged && !hadRuntime) notifySoundPreference();
      throw error;
    }
    activate(prepared.runtime);
    currentSignature = builtinSignature;
    update({ skins, selectedId });
  } else {
    const hadRuntime = current !== null;
    activate(null); currentSignature = null; update({ skins, selectedId: null });
    if (soundPreferenceChanged && !hadRuntime) notifySoundPreference();
  }
}

export function initializeCustomSkins(): Promise<void> {
  if (initialized) return pending;
  initialized = true;
  return operation(readSaved, true);
}

async function installPrepared(skin: ImportedSkin, shouldActivate = true, assertCurrent?: () => void): Promise<void> {
  assertCurrent?.();
  const prepared = await prepareSkinRuntime(skin);
  try { assertCurrent?.(); await saveSkin(prepared.skin, shouldActivate, assertCurrent); }
  catch (error) { prepared.runtime.dispose(); throw error; }
  if (shouldActivate) { activate(prepared.runtime); currentSignature = signature(prepared.skin); }
  else prepared.runtime.dispose();
  update({ skins: [prepared.skin, ...state.skins.filter(value => value.id !== skin.id)].sort((a, b) => b.importedAt - a.importedAt), ...(shouldActivate ? { selectedId: skin.id } : {}), notice: shouldActivate ? `已添加并使用「${skin.name}」` : `已保存「${skin.name}」到本机` });
}

export const customSkinActions = {
  setUseSkinSounds(enabled: boolean): Promise<void> {
    return operation(async () => {
      if (enabled === state.useSkinSounds) return;
      await persistUseSkinSounds(enabled);
      update({ useSkinSounds: enabled, notice: enabled ? '已开启皮肤音效' : '已关闭皮肤音效' });
      notifySoundPreference();
    });
  },
  importFile(file: File): Promise<void> { return operation(async () => installPrepared(await importSkin(file))); },
  install(skin: ImportedSkin, shouldActivate = true, assertCurrent?: () => void): Promise<void> { return operation(async () => installPrepared(skin, shouldActivate, assertCurrent), false, true); },
  select(id: string | null): Promise<void> {
    return operation(async () => {
      if (id === state.selectedId) return;
      if (id === null) {
        await selectSkinId(null); activate(null); currentSignature = null; update({ selectedId: null, notice: '已恢复默认皮肤' }); return;
      }
      const builtin = getBuiltinSkin(id);
      if (builtin) {
        const prepared = await prepareBuiltinSkin(builtin.id);
        try { await selectSkinId(builtin.id); }
        catch (error) { prepared.runtime.dispose(); throw error; }
        activate(prepared.runtime);
        currentSignature = `builtin:${builtin.id}`;
        update({ selectedId: builtin.id, notice: `已使用「${builtin.name}」` });
        return;
      }
      const skin = (await listSkins()).find(value => value.id === id);
      if (!skin) throw new Error('所选皮肤已不存在，请重新读取');
      const prepared = await prepareSkinRuntime(skin);
      try { await saveSkin(prepared.skin, true); }
      catch (error) { prepared.runtime.dispose(); throw error; }
      activate(prepared.runtime);
      currentSignature = signature(prepared.skin);
      update({ skins: state.skins.map(value => value.id === id ? prepared.skin : value), selectedId: id, notice: `已使用「${skin.name}」` });
    });
  },
  remove(id: string): Promise<void> {
    return operation(async () => {
      await deleteSkin(id);
      if (state.selectedId === id) { activate(null); currentSignature = null; }
      update({ skins: state.skins.filter(skin => skin.id !== id), selectedId: state.selectedId === id ? null : state.selectedId, notice: '已删除本机皮肤' });
    });
  },
  reload(): Promise<void> { initialized = true; return operation(readSaved, true); },
};
