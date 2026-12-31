import { getBuiltinSkin, loadBuiltinSkin } from './builtinSkins';
import { importSkin } from './skinImport';
import { prepareSkinRuntime, type CustomSkinRuntime } from './skinRuntime';
import { deleteSkin, getSelectedSkinId, getUseSkinSounds, listSkins, saveSkin, selectSkinId, setUseSkinSounds as persistUseSkinSounds } from './skinStore';
import type { ImportedSkin } from './types';
import type { ActiveLocalSkinState } from '../DesktopLocalSkinsPanel';
import {
  clearActiveLocalSkinRef,
  fetchDesktopLocalSkinBundle,
  isDesktopLocalSkinsEnabled,
  loadActiveLocalSkinRef,
  saveActiveLocalSkinRef,
} from '../../lib/desktopLocalSkins';

export interface CustomSkinState {
  skins: ImportedSkin[];
  selectedId: string | null;
  activeLocalSkin: ActiveLocalSkinState | null;
  useSkinSounds: boolean;
  loading: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

let state: CustomSkinState = { skins: [], selectedId: null, activeLocalSkin: null, useSkinSounds: true, loading: true, busy: false, error: null, notice: null };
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
    clearActiveLocalSkinRef();
    activate(prepared.runtime);
    currentSignature = signature(prepared.skin);
    update({ skins: skins.map(skin => skin.id === selectedId ? prepared.skin : skin), selectedId, activeLocalSkin: null });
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
      clearActiveLocalSkinRef();
      activate(null);
      currentSignature = null;
      update({ skins, selectedId: persistFailed ? selectedId : null, activeLocalSkin: null });
      if (soundPreferenceChanged && !hadRuntime) notifySoundPreference();
      throw error;
    }
    clearActiveLocalSkinRef();
    activate(prepared.runtime);
    currentSignature = builtinSignature;
    update({ skins, selectedId, activeLocalSkin: null });
  } else {
    const savedLocal = isDesktopLocalSkinsEnabled() ? loadActiveLocalSkinRef() : null;
    if (savedLocal) {
      try {
        const localSkin = await fetchDesktopLocalSkinBundle(savedLocal.skinKey);
        const prepared = await prepareSkinRuntime(localSkin);
        activate(prepared.runtime);
        currentSignature = signature(prepared.skin);
        update({
          skins,
          selectedId: null,
          activeLocalSkin: {
            folder: savedLocal.folder,
            skinKey: savedLocal.skinKey,
            name: prepared.skin.name,
            warnings: prepared.skin.warnings,
            hasSounds: prepared.runtime.decoded.size > 0,
          },
        });
        if (soundPreferenceChanged) notifySoundPreference();
        return;
      } catch {
        clearActiveLocalSkinRef();
        activate(null);
        currentSignature = null;
        update({ skins, selectedId: null, activeLocalSkin: null, notice: `上次使用的本地皮肤「${savedLocal.name}」已无法读取，已恢复默认皮肤` });
        if (soundPreferenceChanged) notifySoundPreference();
        return;
      }
    }
    const hadRuntime = current !== null;
    activate(null); currentSignature = null; update({ skins, selectedId: null, activeLocalSkin: null });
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
  if (shouldActivate) { clearActiveLocalSkinRef(); activate(prepared.runtime); currentSignature = signature(prepared.skin); }
  else prepared.runtime.dispose();
  update({ skins: [prepared.skin, ...state.skins.filter(value => value.id !== skin.id)].sort((a, b) => b.importedAt - a.importedAt), ...(shouldActivate ? { selectedId: skin.id, activeLocalSkin: null } : {}), notice: shouldActivate ? `已添加并使用「${skin.name}」` : `已保存「${skin.name}」到本机` });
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
      if (id === state.selectedId && !(id === null && state.activeLocalSkin)) return;
      if (id === null) {
        clearActiveLocalSkinRef();
        await selectSkinId(null); activate(null); currentSignature = null; update({ selectedId: null, activeLocalSkin: null, notice: '已恢复默认皮肤' }); return;
      }
      const builtin = getBuiltinSkin(id);
      if (builtin) {
        const prepared = await prepareBuiltinSkin(builtin.id);
        try { await selectSkinId(builtin.id); }
        catch (error) { prepared.runtime.dispose(); throw error; }
        clearActiveLocalSkinRef();
        activate(prepared.runtime);
        currentSignature = `builtin:${builtin.id}`;
        update({ selectedId: builtin.id, activeLocalSkin: null, notice: `已使用「${builtin.name}」` });
        return;
      }
      const skin = (await listSkins()).find(value => value.id === id);
      if (!skin) throw new Error('所选皮肤已不存在，请重新读取');
      const prepared = await prepareSkinRuntime(skin);
      try { await saveSkin(prepared.skin, true); }
      catch (error) { prepared.runtime.dispose(); throw error; }
      clearActiveLocalSkinRef();
      activate(prepared.runtime);
      currentSignature = signature(prepared.skin);
      update({ skins: state.skins.map(value => value.id === id ? prepared.skin : value), selectedId: id, activeLocalSkin: null, notice: `已使用「${skin.name}」` });
    });
  },
  activateDesktopLocalSkin(folder: string, skinKey: string): Promise<void> {
    return operation(async () => {
      const fetched = await fetchDesktopLocalSkinBundle(skinKey);
      const prepared = await prepareSkinRuntime(fetched);
      try {
        await selectSkinId(null);
      } catch (error) {
        prepared.runtime.dispose();
        throw error;
      }
      activate(prepared.runtime);
      currentSignature = signature(prepared.skin);
      saveActiveLocalSkinRef({ folder, skinKey, name: prepared.skin.name });
      update({
        selectedId: null,
        activeLocalSkin: {
          folder,
          skinKey,
          name: prepared.skin.name,
          warnings: prepared.skin.warnings,
          hasSounds: prepared.runtime.decoded.size > 0,
        },
        notice: `已读取并使用本地皮肤「${prepared.skin.name}」`,
      });
    });
  },
  importDesktopLocalSkin(skinKey: string): Promise<void> {
    return operation(async () => {
      const fetched = await fetchDesktopLocalSkinBundle(skinKey, crypto.randomUUID());
      await installPrepared(fetched, false);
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
