import { renderPatchKey } from '@shared/workshop/trackRender';
import { HsbCheckbox } from '@/components/ui';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, FileJson, FolderOpen, Layers, Music2, Play, Plus, RotateCcw, Save, SlidersHorizontal, Trash2, Undo2, Redo2, Usb, Waves } from 'lucide-react';
import { toast } from 'sonner';
import TopBar from '@/components/TopBar';
import { useStore } from '@/store';
import type { SoundEntry } from '@/types';
import { claimAudition } from '@/lib/audio/auditionGate';
import { usePageReady } from '@/lib/pageTransition';
import { setLeaveGuard } from '@/lib/leaveGuard';
import { createWorkshopLeaveGuard } from '@/workshop/leaveGuard';
import { STRETCH_LICENSE } from '@/workshop/licenses';
import { DEFAULT_PATCH, EFFECTS, MAX_TRACK_OFFSET, noteName, parseRecipe, type HistoryAction, type Patch, type Effect, type Wave } from '@/workshop/model';
import { Param, Piano } from '@/workshop/Controls';
import { TrackWaveform } from '@/workshop/TrackWaveform';
import { trackWaveformKey, type TrackWaveformState } from '@/workshop/waveform';
import { WorkshopPlayer } from '@/workshop/player';
import { WorkshopCloudSave } from '@/workshop/WorkshopCloudSave';
import { WorkshopExportButton } from '@/workshop/WorkshopExportButton';
import { exportPresentation, type ExportProgress } from '@/workshop/exportPresentation';
import { CombinationRenderCache, combinationAudioKey } from '@/workshop/combinationCache';
import { WorkshopProjects } from '@/workshop/WorkshopProjects';
import { hydrateWorkspace } from '@/workshop/hydrate';
import type { ProjectTask } from '@/workshop/projects';
import { WorkshopLibrary } from '@/workshop/WorkshopLibrary';
import { SampleCredits } from '@/workshop/SampleCredits';
import { cleanSamplePatch, readWorkshopInput, type AudioInput } from '@/workshop/sampleImport';
import type { DrumSelection } from '@/workshop/DrumSampleBrowser';
import { takeWorkshopEdit } from '@/workshop/libraryRequest';
import { postDesktopMessage, subscribeDesktopHostMessages } from '@/lib/desktopBridge';
import { WorkshopMidi, type MidiState } from '@/workshop/midi';
import { keyboardNote, isTypingTarget } from '@/workshop/input';
import { buildTrackWav, buildCombinationWav, buildCombinationZip, renderCombination, type CollectionInput, type CombinationExport } from '@/workshop/combination';
import { activeTrack, createTrack, duplicateTrack, hasWorkspaceDraftChanges, MAX_WORKSPACE_TRACKS, validateTrackAddition, validateTrackReplacement, workspaceDraft, type RuntimeTrack } from '@/workshop/workspace';
import { createWorkspaceHistory, workspaceHistoryReducer, type WorkspaceHistoryAction } from '@/workshop/structuralHistory';
import { WorkspaceDraftConflictError, WorkspaceDraftWriter, deleteRecipe, flushUntilClean, loadWorkspaceDraft, loadRecipes, storeRecipe, type SampleAsset, type SavedRecipe, type WorkspaceDraft } from '@/workshop/storage';
import './WorkshopPage.css';
import { AppSelect } from '@/components/ui/app-select';

const WAVES: [Wave, string][] = [['sine', '正弦波'], ['triangle', '三角波'], ['square', '方波'], ['sawtooth', '锯齿波'], ['noise', '噪声']];
const EMPTY_PATCH = JSON.stringify(parseRecipe(JSON.stringify(DEFAULT_PATCH)));
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试';
function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
function safeName(name: string): string { return Array.from(name, char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').trim().slice(0, 80) || '我的音效'; }
function collectTrack(track: RuntimeTrack): CollectionInput {
  return { id: track.id, patch: track.history.present, sample: track.buffer, asset: track.sample, note: track.note, gain: track.history.present.gain ?? 1, included: track.included };
}
function mixKeyOf(tracks: readonly RuntimeTrack[]): string { return combinationAudioKey(tracks.map(collectTrack)); }
interface MixStatus { key: string; rawPeak: number; peak: number; attenuation: number; duration: number; bypass: boolean }
const decibels = (amplitude: number): string => amplitude > 0 ? `${(20 * Math.log10(amplitude)).toFixed(1)} dBFS` : '−∞ dBFS';

export default function WorkshopPage() {
  const [workspaceHistory, setWorkspaceHistory] = useState(createWorkspaceHistory);
  const workspace = workspaceHistory.present;
  const workspaceRef = useRef(workspace);
  const historyRef = useRef(workspaceHistory);
  const lastScheduledWorkspace = useRef(workspace);
  const structuralCounts = { undo: workspaceHistory.past.length, redo: workspaceHistory.future.length };
  const updateWorkspace = useCallback((action: WorkspaceHistoryAction) => {
    const next = workspaceHistoryReducer(historyRef.current, action);
    historyRef.current = next;
    workspaceRef.current = next.present;
    setWorkspaceHistory(next);
  }, []);
  const structuralUndoOnce = useCallback(() => updateWorkspace({ type: 'undo-structure' }), [updateWorkspace]);
  const structuralRedoOnce = useCallback(() => updateWorkspace({ type: 'redo-structure' }), [updateWorkspace]);
  const dispatch = useCallback((action: HistoryAction) => updateWorkspace({ type: 'edit', action }), [updateWorkspace]);
  const setSelected = useCallback((note: number) => updateWorkspace({ type: 'note', note }), [updateWorkspace]);
  const currentTrack = activeTrack(workspace), history = currentTrack.history;
  const p = history.present;
  const [ready, setReady] = useState(false);
  const asset = currentTrack.sample, sample = currentTrack.buffer, selected = currentTrack.note;
  const [base, setBase] = useState(60);
  const [held, setHeld] = useState<number[]>([]);
  const [waveState, setWave] = useState<TrackWaveformState | null>(null);
  const wave = waveState?.key === trackWaveformKey(collectTrack(currentTrack)) ? waveState : null;
  const renderError = wave?.error ?? '';
  const onWaveState = useCallback((state: TrackWaveformState) => {
    if (state.key === trackWaveformKey(collectTrack(activeTrack(workspaceRef.current)))) setWave(state);
  }, []);
  const [cacheStatus, setCacheStatus] = useState('正在恢复本机草稿…');
  const [cacheFailed, setCacheFailed] = useState(false);
  const [canCache, setCanCache] = useState(false);
  const [busy, setBusy] = useState('');
  const [recipes, setRecipes] = useState<SavedRecipe[]>([]);
  const [midi, setMidi] = useState<MidiState>({ status: '可选：连接实体 MIDI 键盘', devices: [], selected: '', connected: false });
  const [midiRequested, setMidiRequested] = useState(false);
  const player = useRef<WorkshopPlayer | null>(null);
  const midiRef = useRef<WorkshopMidi | null>(null);
  const writer = useRef<WorkspaceDraftWriter | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const recipeInput = useRef<HTMLInputElement>(null);
  const fileIntent = useRef<'add' | 'replace'>('add');
  const importRequest = useRef<AbortController | null>(null);
  const importSerial = useRef(0);
  const active = useRef(true);
  const exportRequest = useRef<AbortController | null>(null);
  const mixRequest = useRef<AbortController | null>(null);
  const analysisRequest = useRef<AbortController | null>(null);
  const [exportMode, setExportMode] = useState<'single' | 'zip' | 'mix'>('single');
  const [exportBusy, setExportBusy] = useState('');
  const [mixPending, setMixPending] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [combinationCache] = useState(() => new CombinationRenderCache());
  const [mixStatus, setMixStatus] = useState<MixStatus | null>(null);
  const [mixFailure, setMixFailure] = useState<{ key: string; message: string } | null>(null);
  const [analysisPending, setAnalysisPending] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const trackPreview = useRef<{ id: string; bypass: boolean } | null>(null);
  const previewPlayer = useRef<WorkshopPlayer | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const previewSerial = useRef(0);
  const libraryRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const cardElements = useRef(new Map<string, HTMLElement>());
  const selectionAnchor = useRef<{ id: string; top: number } | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryFocus, setLibraryFocus] = useState<{ query: string; ts: number; focus: boolean } | null>(null);
  const selectedSound = useStore(state => state.selectedSound);
  const volume = useStore(state => state.volume);
  const liveView = useStore(state => state.view);
  const available = ready && liveView === 'workshop';
  const enabledCount = p.effects.filter(effect => effect.enabled).length;
  const loop = p.mode === 'synth' && p.loop === true;
  usePageReady(ready);
  useLayoutEffect(() => {
    const anchor = selectionAnchor.current, scroller = scrollRef.current;
    if (!anchor || anchor.id !== currentTrack.id || !scroller) return;
    selectionAnchor.current = null;
    const card = cardElements.current.get(anchor.id);
    if (card) scroller.scrollTop += card.getBoundingClientRect().top - anchor.top;
  }, [currentTrack.id]);

  const report = useCallback((error: unknown) => { if (active.current) toast.error(errorText(error)); }, []);
  const stopPreview = useCallback((keepAnalysis = false) => { previewSerial.current++; previewRequest.current?.abort(); previewRequest.current = null; previewPlayer.current?.stopAll(); mixRequest.current?.abort(); mixRequest.current = null; setMixPending(false); if (!keepAnalysis) { analysisRequest.current?.abort(); analysisRequest.current = null; setAnalysisPending(false); } }, [setMixPending, setAnalysisPending]);
  const cancelExport = useCallback(() => { exportRequest.current?.abort(); exportRequest.current = null; setExportBusy(''); setExportProgress(null); }, [setExportBusy, setExportProgress]);
  const cancelImport = useCallback(() => { if (importRequest.current) { importSerial.current++; importRequest.current.abort(); importRequest.current = null; setBusy(''); } }, [setBusy]);
  const play = useCallback((id: string, note: number, velocity: number, bypass = false) => {
    if (useStore.getState().view !== 'workshop' || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    if (!Number.isInteger(note) || note < 0 || note > 127) return;
    stopPreview(); player.current?.stopPrefix('preview:mix');
    setSelected(note);
    void player.current?.noteOn(id, note, velocity, bypass).catch(report);
  }, [report, setSelected, stopPreview]);
  useEffect(() => {
    active.current = true;
    const engine = new WorkshopPlayer(setHeld); player.current = engine;
    const rawPreview = new WorkshopPlayer(() => {}, undefined, undefined, 'workshop-library'); previewPlayer.current = rawPreview;
    const identityOf = (state: ReturnType<typeof useStore.getState>) => state.user ? `${state.user.id}:${state.user.role}:${state.user.status}` : 'guest';
    let identity = identityOf(useStore.getState());
    const unsubscribe = useStore.subscribe((state, previous) => { const next = identityOf(state); if (next !== identity || (previous.view === 'workshop' && state.view !== 'workshop')) { identity = next; combinationCache.clear(); trackPreview.current = null; cancelImport(); cancelExport(); stopPreview(); engine.stopAll(); } });
    const controller = new WorkshopMidi(setMidi, (id, note, velocity) => play(id, note, velocity), id => engine.noteOff(id), () => engine.stopAll()); midiRef.current = controller;
    let live = true;
    let drafts: WorkspaceDraftWriter | undefined;
    const onDraftSaved = (error: unknown) => {
      if (!live) return;
      setCacheFailed(!!error);
      if (error instanceof WorkspaceDraftConflictError) {
        setCanCache(false);
        setCacheStatus(error.message);
        report(error);
        return;
      }
      setCacheStatus(error ? '本机缓存失败；请导出配方和 WAV，或点击重试' : '草稿已保存在本机');
    };
    void (async () => {
      try {
        const draft = await loadWorkspaceDraft();
        if (!live) return;
        if (draft) {
          // 素材准备失败也保留原Blob；副本共享同一次解码，避免误触容量上限。
          const restored = await hydrateWorkspace(draft, engine.audioContext(), { assertCurrent() { if (!live) throw new DOMException('工坊已关闭', 'AbortError'); }, onDecodeError: report });
          if (!live) return;
          lastScheduledWorkspace.current = restored;
          updateWorkspace({ type: 'restore', state: restored });
        }
        drafts = new WorkspaceDraftWriter(undefined, onDraftSaved, draft?.revision ?? 0);
        writer.current = drafts;
        setCanCache(true);
        setCacheStatus('草稿仅保存在本机，不会自动上传');
      } catch (error) { if (live) { setCacheFailed(true); setCacheStatus('无法恢复本机草稿；原记录未清除，导出前请勿关闭页面'); report(error); } }
      finally { if (live) setReady(true); }
      try { const items = loadRecipes(); if (live) setRecipes(items); } catch (error) { if (live) report(error); }
    })();
    return () => {
      live = false; active.current = false; importRequest.current?.abort(); exportRequest.current?.abort();
      void drafts?.flush().catch(() => {}); unsubscribe(); combinationCache.clear(); stopPreview(); rawPreview.dispose(); controller.dispose(); engine.dispose();
      if (player.current === engine) player.current = null;
    };
  }, [play, report, cancelImport, cancelExport, stopPreview, updateWorkspace, combinationCache]);
  // 仅当真正影响单音渲染的参数或采样变化时才重建播放器缓存，避免改轨道名或偏移打断试听。
  const playerPatchRef = useRef(p);
  useLayoutEffect(() => { playerPatchRef.current = p; }, [p]);
  const playerPatchKey = useMemo(() => renderPatchKey(p), [p]);
  useEffect(() => {
    previewSerial.current++;
    previewRequest.current?.abort();
    previewRequest.current = null;
    previewPlayer.current?.stopAll();
    mixRequest.current?.abort();
    mixRequest.current = null;
    analysisRequest.current?.abort();
    analysisRequest.current = null;
    player.current?.configure(playerPatchRef.current, sample);
    const request = trackPreview.current, track = activeTrack(workspaceRef.current); trackPreview.current = null;
    if (request?.id === track.id) play(`preview:${request.bypass ? 'dry' : 'processed'}`, track.note, 1, request.bypass);
    queueMicrotask(() => {
      if (!active.current) return;
      if (!mixRequest.current) setMixPending(false);
      if (!analysisRequest.current) setAnalysisPending(false);
    });
  }, [playerPatchKey, sample, currentTrack.id, play]);
  useEffect(() => { player.current?.setTrackGain(p.gain ?? 1); }, [p.gain]);
  useEffect(() => { player.current?.setVolume(volume); previewPlayer.current?.setVolume(volume); }, [volume]);
  useEffect(() => {
    if (!available) { player.current?.stopAll(); return; }
    if (canCache && writer.current && hasWorkspaceDraftChanges(lastScheduledWorkspace.current, workspace)) {
      writer.current.schedule(workspaceDraft(workspace));
      lastScheduledWorkspace.current = workspace;
    }
  }, [available, canCache, workspace]);
  useEffect(() => {
    if (!available) return;
    const { guard, cancel } = createWorkshopLeaveGuard({
      isActive: () => useStore.getState().view === 'workshop',
      canCache,
      getWriter: () => writer.current,
      flushUntilClean: (drafts) => flushUntilClean(drafts as WorkspaceDraftWriter),
      stopActiveWork: () => {
        player.current?.stopAll(); stopPreview(); cancelImport(); cancelExport();
      },
      confirmLeaveWithoutCache: () =>
        confirmDialog('工坊草稿尚未成功保存到本机。离开可能丢失当前制作；建议先取消并导出配方和 WAV。仍要离开吗？'),
    });
    const remove = setLeaveGuard(guard);
    const unload = (event: BeforeUnloadEvent) => {
      if (!canCache || writer.current?.dirty) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', unload);
    return () => { cancel(); remove(); window.removeEventListener('beforeunload', unload); };
  }, [available, canCache, stopPreview, cancelImport, cancelExport]);
  useEffect(() => {
    const keys = new Map<string, number>();
    const blocked = () => useStore.getState().view !== 'workshop' || !available || !!document.querySelector('[role="dialog"], [role="alertdialog"]');
    const down = (event: KeyboardEvent) => {
      if (blocked() || isTypingTarget(event.target as HTMLElement)) return;
      if (event.key === 'Escape') {
        const hasActive = trackPreview.current !== null || keys.size > 0;
        if (hasActive) event.preventDefault();
        trackPreview.current = null;
        player.current?.stopAll();
        stopPreview();
        cancelImport();
        keys.clear();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && ['KeyZ', 'KeyY'].includes(event.code)) {
        event.preventDefault(); if (!event.repeat) dispatch({ type: event.code === 'KeyY' || event.shiftKey ? 'redo' : 'undo' }); return;
      }
      const note = keyboardNote(event, base);
      if (note === null) return;
      event.preventDefault(); keys.set(event.code, note); play(`keyboard:${event.code}`, note, .8);
    };
    const up = (event: KeyboardEvent) => { if (keys.delete(event.code)) { event.preventDefault(); player.current?.noteOff(`keyboard:${event.code}`); } };
    const stop = () => { keys.clear(); trackPreview.current = null; player.current?.stopAll(); stopPreview(); void writer.current?.flush().catch(() => {}); dispatch({ type: 'end' }); };
    const visibility = () => { if (document.hidden) stop(); };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', stop); document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', stop);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', stop); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', stop); player.current?.stopAll(); };
  }, [available, base, play, stopPreview, cancelImport, dispatch]);

  const set = (changes: Partial<Patch>) => dispatch({ type: 'set', patch: { ...p, ...changes } });
  const changeEffect = (index: number, changes: Partial<Effect>) => set({ effects: p.effects.map((effect, i) => i === index ? { ...effect, ...changes } : effect) });
  const reorder = (index: number, direction: number) => {
    const effects = [...p.effects]; [effects[index], effects[index + direction]] = [effects[index + direction], effects[index]]; set({ effects });
  };
  const applyPatch = (patch: Patch) => { dispatch({ type: 'set', patch }); setSelected(patch.note); };
  const chooseTrack = (id: string) => { cancelImport(); stopPreview(); player.current?.stopAll(); trackPreview.current = null; if (id !== workspaceRef.current.activeId) { const card = cardElements.current.get(id); if (card) selectionAnchor.current = { id, top: card.getBoundingClientRect().top }; } updateWorkspace({ type: 'select', id }); };
  const copyTrack = (track: RuntimeTrack) => {
    try {
      cancelImport(); stopPreview(); player.current?.stopAll();
      const copy = duplicateTrack(track, crypto.randomUUID()); validateTrackAddition(workspaceRef.current, copy);
      const card = cardElements.current.get(track.id); if (card) selectionAnchor.current = { id: copy.id, top: card.getBoundingClientRect().top };
      updateWorkspace({ type: 'add', track: copy, afterId: track.id }); toast.success('已复制音效，参数可独立调整');
    } catch (error) { report(error); }
  };
  const editTrack = (id: string, changes: Partial<Patch>) => {
    const track = workspaceRef.current.tracks.find(item => item.id === id); if (!track) return;
    stopPreview(); updateWorkspace({ type: 'edit', id, action: { type: 'set', patch: { ...track.history.present, ...changes } } });
  };
  const previewTrack = (track: RuntimeTrack, bypass = false) => {
    if (track.id !== workspaceRef.current.activeId) { chooseTrack(track.id); trackPreview.current = { id: track.id, bypass }; }
    else { player.current?.stopAll(); play(`preview:${bypass ? 'dry' : 'processed'}`, track.note, 1, bypass); }
  };
  const addSynth = () => {
    try {
      cancelImport(); stopPreview();
      const track = createTrack({ ...structuredClone(DEFAULT_PATCH), name: `合成音效 ${workspaceRef.current.tracks.length + 1}` });
      validateTrackAddition(workspaceRef.current, track); updateWorkspace({ type: 'add', track });
    } catch (error) { report(error); }
  };
  const chooseFiles = (intent: 'add' | 'replace') => { fileIntent.current = intent; if (fileInput.current) { fileInput.current.multiple = intent === 'add'; fileInput.current.click(); } };
  const importAudio = useCallback(async (file?: File | File[], entry?: SoundEntry, drum?: DrumSelection, replace = false) => {
    const engine = player.current; if (!engine || !available) return;
    const chosenEntry = entry ?? useStore.getState().selectedSound;
    const inputs: AudioInput[] = file ? (Array.isArray(file) ? file : [file]).map(item => ({ kind: 'file', file: item })) : drum ? [{ kind: 'drum', ...drum }] : chosenEntry ? [{ kind: 'library', entry: chosenEntry }] : [];
    if (!inputs.length) { report(new Error('请从音效库选择一条音效')); return; }
    const targetId = workspaceRef.current.activeId;
    const request = ++importSerial.current;
    importRequest.current?.abort(); const controller = new AbortController(); importRequest.current = controller;
    engine.stopAll(); stopPreview(); setBusy('正在导入音效…');
    try {
      for (const input of inputs) {
        const before = workspaceRef.current;
        const first = before.tracks[0];
        const placeholder = before.tracks.length === 1 && !first.sample && first.included && first.note === DEFAULT_PATCH.note && !first.history.past.length && !first.history.future.length && JSON.stringify(first.history.present) === EMPTY_PATCH;
        if (!replace && !placeholder && before.tracks.length >= MAX_WORKSPACE_TRACKS) throw new Error(`最多添加 ${MAX_WORKSPACE_TRACKS} 组音效，已添加的内容已保留`);
        const loaded = await readWorkshopInput(engine.audioContext(), input, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
        if (!active.current || request !== importSerial.current || controller.signal.aborted) return;
        const state = workspaceRef.current, patch = cleanSamplePatch(DEFAULT_PATCH, loaded.name, loaded.buffer.duration, loaded.origin);
        const asset: SampleAsset = { name: loaded.name, blob: loaded.blob, ...(loaded.origin ? { origin: loaded.origin } : {}) };
        const id = replace ? targetId : placeholder ? state.activeId : crypto.randomUUID();
        const track: RuntimeTrack = { ...createTrack(patch, id), sample: asset, buffer: loaded.buffer };
        // 容量核对在实际提交前进行；更换只计算当前轨以外的素材。
        if (replace || placeholder) validateTrackReplacement(state, track); else validateTrackAddition(state, track);
        if (replace || placeholder) updateWorkspace({ type: 'replace-source', id, patch, sample: asset, buffer: loaded.buffer });
        else updateWorkspace({ type: 'add', track });
      }
      toast.success(inputs.length > 1 ? `已添加 ${inputs.length} 组音效` : replace ? '已更换当前音效' : '已添加音效');
      requestAnimationFrame(() => { if (active.current && request === importSerial.current) previewRef.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
    } catch (error) { if (active.current && request === importSerial.current && !controller.signal.aborted) report(error); }
    finally { if (active.current && request === importSerial.current) { importRequest.current = null; setBusy(''); } }
  }, [available, report, stopPreview, updateWorkspace, setBusy]);
  useEffect(() => {
    if (!available) return;
    let live = true;
    queueMicrotask(() => { if (live) { const entry = takeWorkshopEdit(); if (entry) void importAudio(undefined, entry); } });
    return () => { live = false; };
  }, [available, importAudio]);
  useEffect(() => {
    if (!available) return;
    return subscribeDesktopHostMessages((msg) => {
      if (msg.type === 'editSound' && msg.sound && typeof msg.sound === 'object') {
        const sound = msg.sound as SoundEntry;
        useStore.getState().setSelectedSound(sound);
        void importAudio(undefined, sound);
      } else if (msg.type === 'openProjects') {
        document.querySelector<HTMLButtonElement>('[data-testid="workshop-projects"]')?.click();
      } else if (msg.type === 'hostDeactivated') {
        stopPreview();
        player.current?.stopAll();
        trackPreview.current = null;
        void writer.current?.flush().catch(() => {});
      }
    }, ['editSound', 'openProjects', 'hostDeactivated']);
  }, [available, importAudio, stopPreview]);
  useEffect(() => {
    return subscribeDesktopHostMessages((msg) => {
      if (msg.type === 'flushWorkshopDraft') {
        stopPreview();
        player.current?.stopAll();
        trackPreview.current = null;
        void (async () => {
          try {
            // An edit can precede React's debounced autosave effect, or occur while IDB is unavailable.
            const unscheduled = () => hasWorkspaceDraftChanges(lastScheduledWorkspace.current, workspaceRef.current);
            for (let attempt = 0; attempt < 10; attempt++) {
              if (unscheduled()) {
                if (!canCache || !writer.current) throw new Error('工坊草稿无法写入本机缓存');
                writer.current.schedule(workspaceDraft(workspaceRef.current));
                lastScheduledWorkspace.current = workspaceRef.current;
              }
              if (writer.current) await flushUntilClean(writer.current);
              if (!unscheduled()) break;
            }
            if (unscheduled()) throw new Error('工坊内容仍在修改');
            postDesktopMessage({ type: 'flushWorkshopDraftDone', requestId: msg.requestId, ok: true });
          } catch {
            postDesktopMessage({ type: 'flushWorkshopDraftDone', requestId: msg.requestId, ok: false });
          }
        })();
      }
    }, ['flushWorkshopDraft']);
  }, [stopPreview, canCache]);
  const previewAudio = useCallback(async (input: AudioInput) => {
    const engine = previewPlayer.current; if (!engine || !available) return;
    cancelImport(); stopPreview(); const serial = previewSerial.current;
    const controller = new AbortController(); previewRequest.current = controller;
    claimAudition('workshop-library', () => { if (serial === previewSerial.current) stopPreview(); });
    try {
      const context = engine.audioContext(); await context.resume();
      const loaded = await readWorkshopInput(context, input, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
      if (!active.current || serial !== previewSerial.current) return;
      const patch = cleanSamplePatch(DEFAULT_PATCH, loaded.name, loaded.buffer.duration, loaded.origin);
      engine.configure(patch, loaded.buffer);
      engine.setVolume(useStore.getState().volume); await engine.noteOn('preview:library', patch.note, 1);
    } catch (error) { if (active.current && serial === previewSerial.current && !controller.signal.aborted) { report(error); stopPreview(); } }
    finally { if (serial === previewSerial.current) previewRequest.current = null; }
  }, [available, cancelImport, stopPreview, report]);
  const openProject = useCallback(async (draft: WorkspaceDraft, task: Pick<ProjectTask, 'signal' | 'assertCurrent'>) => {
    const engine = player.current; if (!engine) throw new Error('声音引擎尚未就绪');
    const before = workspaceRef.current;
    cancelImport(); cancelExport(); stopPreview(); engine.stopAll(); trackPreview.current = null;
    const assertCurrent = () => { task.signal.throwIfAborted(); task.assertCurrent(); if (workspaceRef.current !== before) throw new Error('当前组合已发生变化，请重新打开工程，原制作未被替换'); };
    const restored = await hydrateWorkspace(draft, engine.audioContext(), { signal: task.signal, assertCurrent });
    assertCurrent(); combinationCache.clear(); selectionAnchor.current = null; updateWorkspace({ type: 'restore', state: restored });
  }, [cancelImport, cancelExport, stopPreview, updateWorkspace, combinationCache]);
  const projectActivity = useCallback((value: boolean) => {
    setProjectBusy(value);
    if (value) { cancelImport(); cancelExport(); stopPreview(); player.current?.stopAll(); trackPreview.current = null; }
  }, [cancelImport, cancelExport, stopPreview, setProjectBusy]);
  const createSnapshot = async () => {
    const track = collectTrack(activeTrack(workspaceRef.current)), patch = track.patch, origin = track.asset?.origin;
    const result = await buildTrackWav(track, { cache: combinationCache });
    return { wav: result.blob, filename: result.filename, sourceKind: patch.mode === 'synth' ? 'synth' as const : origin?.kind ?? 'file' as const, ...(track.asset ? { sourceName: track.asset.name } : {}), ...(patch.mode === 'sample' && origin ? { origin } : {}) };
  };
  const exportWav = async () => {
    if (exportRequest.current) return;
    const state = workspaceRef.current, tracks = state.tracks.map(collectTrack), mode = exportMode;
    const controller = new AbortController(); exportRequest.current = controller; setExportBusy('正在生成…'); setExportProgress(null);
    try {
      const options = { signal: controller.signal, cache: combinationCache, name: state.name, progress: (label: string, done: number, total: number) => { if (exportRequest.current === controller && !controller.signal.aborted) { setExportBusy(label); setExportProgress({ done, total }); } } };
      const result = mode === 'single' ? await buildTrackWav(tracks.find(track => track.id === state.activeId)!, options) : mode === 'zip' ? await buildCombinationZip(tracks, options) : await buildCombinationWav(tracks, options);
      if (!active.current || controller.signal.aborted || exportRequest.current !== controller || useStore.getState().view !== 'workshop') return;
      if (mode === 'mix') { const mixed = result as CombinationExport; setMixStatus({ key: mixKeyOf(state.tracks), rawPeak: mixed.rawPeak, peak: mixed.peak, attenuation: mixed.attenuation, duration: mixed.buffer.duration, bypass: false }); }
      download(result.blob, result.filename); toast.success(mode === 'zip' ? '已打包导出独立 WAV' : mode === 'mix' ? '已导出混合音效' : '已导出当前音效');
    } catch (error) { if (!controller.signal.aborted) report(error); }
    finally { if (exportRequest.current === controller) { exportRequest.current = null; if (active.current) { setExportBusy(''); setExportProgress(null); } } }
  };
  const previewCombination = useCallback(async (bypass = false, audition = true) => {
    if (audition) { stopPreview(true); player.current?.stopAll(); }
    else analysisRequest.current?.abort();
    const request = audition ? mixRequest : analysisRequest, pending = audition ? setMixPending : setAnalysisPending;
    const controller = new AbortController(); request.current = controller; pending(true);
    const tracks = workspaceRef.current.tracks, key = mixKeyOf(tracks); setMixFailure(null);
    try {
      const result = await renderCombination(tracks.map(collectTrack), { signal: controller.signal, bypass, cache: combinationCache });
      if (!active.current || controller.signal.aborted || request.current !== controller) return;
      if (!bypass) setMixStatus({ key, rawPeak: result.rawPeak, peak: result.peak, attenuation: result.attenuation, duration: result.buffer.duration, bypass: false });
      if (audition) await player.current?.playBuffer(result.buffer);
    } catch (error) { if (!controller.signal.aborted) { setMixFailure({ key, message: errorText(error) }); if (audition) report(error); } }
    finally { if (request.current === controller) { request.current = null; if (active.current) pending(false); } }
  }, [stopPreview, report, combinationCache, setMixPending, setAnalysisPending, setMixFailure, setMixStatus]);
  const mixKey = useMemo(() => mixKeyOf(workspace.tracks), [workspace.tracks]);
  useEffect(() => {
    combinationCache.retain(mixKey);
    return () => {
      mixRequest.current?.abort();
      analysisRequest.current?.abort();
      player.current?.stopPrefix('preview:mix');
    };
  }, [combinationCache, mixKey]);
  const currentMixStatus = mixStatus?.key === mixKey ? mixStatus : null;
  const currentMixFailure = mixFailure?.key === mixKey ? mixFailure.message : '';
  useEffect(() => {
    if (!available || exportMode !== 'mix' || mixPending || analysisPending || exportBusy || cloudBusy || projectBusy || !workspace.tracks.some(track => track.included) || currentMixFailure || currentMixStatus) return;
    const timer = setTimeout(() => void previewCombination(false, false), 600);
    return () => clearTimeout(timer);
  }, [available, exportMode, mixPending, analysisPending, exportBusy, cloudBusy, projectBusy, workspace.tracks, currentMixFailure, currentMixStatus, previewCombination]);
  const importRecipe = async (file: File) => {
    const id = workspaceRef.current.activeId;
    try { if (file.size > 65536) throw new Error('配方不能超过 64 KiB'); const patch = parseRecipe(await file.text()); if (active.current && useStore.getState().view === 'workshop') { updateWorkspace({ type: 'edit', id, action: { type: 'set', patch } }); updateWorkspace({ type: 'note', id, note: patch.note }); } }
    catch (error) { report(error); }
  };
  const chosen = { ...p, note: selected };
  const sr = wave?.summary ? `${(wave.summary.sampleRate / 1000).toFixed(1)} kHz` : '44.1 kHz';
  const peak = wave?.summary?.peak ?? 0;
  const currentIndex = workspace.tracks.findIndex(track => track.id === currentTrack.id);
  const includedCount = workspace.tracks.filter(track => track.included).length;
  const atCapacity = workspace.tracks.length >= MAX_WORKSPACE_TRACKS;
  const exportUi = exportPresentation({ mode: exportMode, count: includedCount, available, importBusy: busy, exportBusy, progress: exportProgress, cloudBusy, projectBusy, renderError, mixPending, analysisPending, mixReady: !!currentMixStatus && !currentMixStatus.bypass, mixError: currentMixFailure ?? '' });
  const beginRange = (target: EventTarget) => {
    const input = target as HTMLInputElement;
    if (input.type !== 'range') return;
    const id = input.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
    if (id && id !== workspaceRef.current.activeId) chooseTrack(id);
    dispatch({ type: 'begin' });
  };

  const inspector = <>
          <div className="workshop-track-settings"><Param label={`音效 ${currentIndex + 1} 音量`} value={Math.round((p.gain ?? 1) * 100)} min={0} max={200} step={1} unit="%" disabled={!available} onChange={value => editTrack(currentTrack.id, { gain: value / 100 })} /><Param label={`音效 ${currentIndex + 1} 声像`} value={Math.round((p.pan ?? 0) * 100)} min={-100} max={100} step={1} displayValue={!p.pan ? '居中' : `${p.pan < 0 ? '左' : '右'} ${Math.round(Math.abs(p.pan) * 100)}%`} disabled={!available} onChange={value => editTrack(currentTrack.id, { pan: value / 100 })} /><label className="workshop-offset"><span>起始偏移<small>仅组合</small></span><div><input type="number" aria-label={`音效 ${currentIndex + 1} 起始偏移`} min={0} max={MAX_TRACK_OFFSET * 1000} step={1} disabled={!available} value={Math.round((p.offset ?? 0) * 1000)} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= 0 && value <= MAX_TRACK_OFFSET * 1000) editTrack(currentTrack.id, { offset: value / 1000 }); }} /><span>ms</span></div></label></div>
          <div className="workshop-controls">
            <section className="workshop-envelope workshop-panel" aria-labelledby="workshop-envelope-title"><div className="workshop-panel-title"><h2 id="workshop-envelope-title"><SlidersHorizontal size={16} />音高与包络</h2></div>
              <div className="workshop-param-grid"><Param label="整体移调" value={p.tune} min={-24} max={24} step={1} unit="半音" onChange={tune => set({ tune })} /><Param label="微调" value={p.fine} min={-100} max={100} step={1} unit="音分" onChange={fine => set({ fine })} />
                {p.mode === 'synth' && <Param label="音符时长" value={p.duration} min={.03} max={3} step={.01} unit="s" onChange={duration => set({ duration })} />}
                <Param label="起音" disabled={loop} value={p.attack * 1000} min={1} max={500} step={1} unit="ms" onChange={attack => set({ attack: attack / 1000 })} /><Param label="衰减" disabled={loop} value={p.decay * 1000} min={5} max={1000} step={5} unit="ms" onChange={decay => set({ decay: decay / 1000 })} /><Param label="持续电平" value={Math.round(p.sustain * 100)} min={0} max={100} step={1} unit="%" onChange={sustain => set({ sustain: sustain / 100 })} /><Param label="释音" disabled={loop} value={p.release * 1000} min={5} max={1000} step={5} unit="ms" onChange={release => set({ release: release / 1000 })} />
              </div>
            </section>

          <section className="workshop-effects workshop-panel" aria-labelledby="workshop-effects-title"><div className="workshop-panel-title"><h2 id="workshop-effects-title"><SlidersHorizontal size={16} />效果器链</h2><span>按顺序处理</span></div>
            <div className="workshop-effect-list">{p.effects.map((fx, index) => {
              const schema = EFFECTS[fx.kind];
              return <div className={`workshop-effect${fx.enabled ? ' is-on' : ''}`} key={fx.kind} data-effect={fx.kind}>
                <div className="workshop-effect-heading"><label><HsbCheckbox aria-label={`开启${schema.name}`} checked={fx.enabled} onChange={event => changeEffect(index, { enabled: event.target.checked })} /><span>{schema.name}</span></label><div><button disabled={index === 0} aria-label={`上移${schema.name}`} onClick={() => reorder(index, -1)}><ArrowUp size={13} /></button><button disabled={index === p.effects.length - 1} aria-label={`下移${schema.name}`} onClick={() => reorder(index, 1)}><ArrowDown size={13} /></button></div></div>
                {fx.enabled && <div className="workshop-effect-controls"><Param label={`${schema.name}·${schema.a[0]}`} value={fx.a} min={schema.a[1]} max={schema.a[2]} step={schema.a[3]} unit={schema.a[4]} onChange={a => changeEffect(index, { a })} />{schema.b && <Param label={`${schema.name}·${schema.b[0]}`} value={fx.b} min={schema.b[1]} max={schema.b[2]} step={schema.b[3]} unit={schema.b[4]} onChange={b => changeEffect(index, { b })} />}{schema.wet && <Param label={`${schema.name}·湿声比例`} value={Math.round(fx.mix * 100)} min={0} max={100} step={1} unit="%" onChange={mix => changeEffect(index, { mix: mix / 100 })} />}</div>}
              </div>;
            })}</div>
          </section>
          <section className="workshop-source workshop-panel" aria-labelledby="workshop-source-title"><div className="workshop-panel-title"><h2 id="workshop-source-title"><Waves size={16} />声源</h2><div className="workshop-tabs" role="group" aria-label="声源类型"><button aria-pressed={p.mode === 'sample'} onClick={() => set({ mode: 'sample' })}>采样</button><button aria-pressed={p.mode === 'synth'} onClick={() => set({ mode: 'synth' })}>合成</button></div></div>
            {p.mode === 'synth' ? <>
              <div className="workshop-layer-list">{p.layers.map((layer, index) => <div className="workshop-layer" key={index}><div className="workshop-layer-heading"><span>声部 {index + 1}</span><AppSelect aria-label={`声部 ${index + 1} 波形`} value={layer.wave} onChange={event => set({ layers: p.layers.map((l, i) => i === index ? { ...l, wave: event.target.value as Wave } : l) })}>{WAVES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</AppSelect></div>
                <Param label={`声部 ${index + 1} 音量`} value={Math.round(layer.level * 100)} min={0} max={100} step={1} unit="%" onChange={value => set({ layers: p.layers.map((l, i) => i === index ? { ...l, level: value / 100 } : l) })} />
                {layer.wave !== 'noise' && <Param label={`声部 ${index + 1} 移调`} value={layer.tune} min={-36} max={36} step={1} unit="半音" onChange={value => set({ layers: p.layers.map((l, i) => i === index ? { ...l, tune: value } : l) })} />}
              </div>)}</div>
              <Param label="音高滑动" disabled={loop} value={p.sweep} min={-36} max={36} step={1} unit="半音" onChange={sweep => set({ sweep })} />
              <label className="workshop-loop-toggle"><HsbCheckbox checked={loop} onChange={event => set({ loop: event.target.checked, sequence: event.target.checked ? undefined : p.sequence })} />连续循环片段</label>
              {p.sequence && <div className="workshop-sequence"><span>{p.sequence.length} 次触发，随音符时长缩放</span><button onClick={() => set({ sequence: undefined })}>转为单次触发</button><details><summary>查看触发序列</summary><ol>{p.sequence.map((pulse, i) => <li key={i}>{(pulse.at * p.duration).toFixed(3)} s · {pulse.tune > 0 ? '+' : ''}{pulse.tune} 半音 · 强度 {Math.round(pulse.gain * 100)}%</li>)}</ol></details></div>}
            </> : <div className="workshop-sample">
              {asset && <div className="workshop-sample-info"><strong title={asset.name}>{asset.name}</strong><span>{sample ? `${sample.duration.toFixed(3)} 秒 · ${sample.numberOfChannels} 声道` : '请重新导入素材'}</span></div>}
              <button className="workshop-import" disabled={!!busy} title="WAV / OGG / MP3，最多 20 MiB、15 秒；更换当前音效素材" onClick={() => chooseFiles('replace')}><FolderOpen size={16} />{asset ? '更换音频文件' : '导入音频文件'}</button>
              <button className="workshop-library-pick" disabled={!available} onClick={() => { setLibraryOpen(true); setLibraryFocus({ query: '', ts: Date.now(), focus: true }); libraryRef.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }}>从音效库选音</button>
              {selectedSound && <><button className="workshop-library-pick" disabled={!!busy} onClick={() => void importAudio()}>使用首页选中音效</button><p>{selectedSound.name}</p></>}
              {busy === '正在导入音效…' && <button className="workshop-library-pick" onClick={cancelImport}>取消读取</button>}
              {sample && <div className="workshop-trim"><label>裁剪起点（秒）<input type="number" aria-label="裁剪起点（秒）" min={0} max={Number(sample.duration.toFixed(3))} step={.001} value={Number(p.start.toFixed(3))} onChange={event => { const start = Number(event.target.value); if (Number.isFinite(start) && start >= 0 && start <= p.end - .005) set({ start }); }} /></label><label>裁剪终点（秒）<input type="number" aria-label="裁剪终点（秒）" min={.005} max={Number(sample.duration.toFixed(3))} step={.001} value={Number(p.end.toFixed(3))} onChange={event => { const end = Math.min(sample.duration, Number(event.target.value)); if (Number.isFinite(end) && end >= p.start + .005) set({ end }); }} /></label></div>}
              <label className="workshop-select-label">原始音高<AppSelect aria-label="原始音高对应琴键" value={p.root} onChange={event => set({ root: Number(event.target.value) })}>{Array.from({ length: 128 }, (_, index) => index).map(note => <option key={note} value={note}>{noteName(note)}</option>)}</AppSelect></label>
              <label className="workshop-select-label">移调方式<AppSelect aria-label="移调方式" value={p.pitchMode} onChange={event => set({ pitchMode: event.target.value as Patch['pitchMode'] })}><option value="resample">音高与速度一起变</option><option value="stretch">改变音高，保持时长</option></AppSelect></label>
            </div>}
            <input ref={fileInput} type="file" accept=".wav,.ogg,.mp3,audio/*" className="workshop-hidden" aria-label="导入音频文件" onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void importAudio(files, undefined, undefined, fileIntent.current === 'replace'); }} />
          </section>

          </div>

        <details className="workshop-save workshop-panel" aria-label="保存配方与导出成品"><summary><Save size={14} /><span>当前音效配方</span><span className={`workshop-cache-status${cacheFailed ? ' is-error' : ''}`} role="status">{cacheStatus}</span></summary><div className="workshop-save-actions">{cacheFailed && canCache && <button onClick={() => { writer.current?.schedule(workspaceDraft(workspaceRef.current)); void writer.current?.flush().catch(report); }}>重试缓存</button>}<button disabled={!available} onClick={() => { try { setRecipes(storeRecipe(chosen)); toast.success('配方已保存到本机'); } catch (error) { report(error); } }}><Save size={15} />保存配方</button><button disabled={!available} onClick={() => download(new Blob([JSON.stringify(chosen, null, 2)], { type: 'application/json' }), `${safeName(p.name)}.json`)}><FileJson size={15} />导出配方</button><button disabled={!available} onClick={() => recipeInput.current?.click()}><FolderOpen size={15} />导入配方</button></div>
          <input ref={recipeInput} type="file" accept=".json,application/json" className="workshop-hidden" aria-label="导入参数配方" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importRecipe(file); }} />
          {recipes.length > 0 && <div className="workshop-saved-recipes" aria-label="本机已保存配方">{recipes.map(recipe => <div key={recipe.id}><button onClick={() => applyPatch(recipe.patch)}>{recipe.patch.name || '未命名配方'}</button><button aria-label={`删除配方 ${recipe.patch.name}`} onClick={() => { try { setRecipes(deleteRecipe(recipe.id)); } catch (error) { report(error); } }}><Trash2 size={13} /></button></div>)}</div>}
        </details>
  </>;

  return <div className="workshop-page" data-testid="workshop-page">
    <TopBar />
    <main ref={scrollRef} className="workshop-scroll" onPointerDownCapture={event => beginRange(event.target)} onPointerUpCapture={() => dispatch({ type: 'end' })} onPointerCancelCapture={() => dispatch({ type: 'cancel' })}
      onKeyDownCapture={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) beginRange(event.target); }}
      onKeyUpCapture={event => { if ((event.target as HTMLInputElement).type === 'range') dispatch({ type: 'end' }); }} onBlurCapture={event => { if ((event.target as HTMLInputElement).type === 'range' && (event.relatedTarget as HTMLInputElement | null)?.type !== 'range') dispatch({ type: 'end' }); }}>
      <div className="workshop-content">
        <header className="workshop-heading"><h1><Waves size={25} aria-hidden="true" />音效工坊</h1>
          <div className="workshop-heading-actions" data-tour="workshop-export"><WorkshopCloudSave disabled={!available || !!busy || !!exportBusy || projectBusy || !!renderError} createSnapshot={createSnapshot} onBusyChange={setCloudBusy} currentTrack />
            <WorkshopExportButton mode={exportMode} label={exportUi.label} ariaLabel={exportUi.ariaLabel} disabled={exportUi.disabled} menuDisabled={exportUi.menuDisabled} status={exportUi.status} busy={exportUi.busy} onCancel={exportBusy ? cancelExport : undefined} onExport={() => void exportWav()} onModeChange={setExportMode} /></div>
        </header>
        <div className="workshop-body">
        <div className="workshop-workspace">
        <section className="workshop-rack workshop-panel" aria-labelledby="workshop-rack-title" data-tour="workshop-rack"><div className="workshop-rack-heading"><div className="workshop-rack-name"><h2 id="workshop-rack-title"><Layers size={17} />音效组合</h2><input aria-label="组合名称" maxLength={80} value={workspace.name} onChange={event => updateWorkspace({ type: 'rename', name: event.target.value })} /><span>{workspace.tracks.length} / {MAX_WORKSPACE_TRACKS}</span><WorkshopProjects disabled={!available || !!busy || !!exportBusy || cloudBusy} createSnapshot={() => workspaceDraft(workspaceRef.current)} onOpen={openProject} onBusyChange={projectActivity} /></div><div className="workshop-rack-actions"><button className="workshop-structural-history" disabled={!available || !structuralCounts.undo} onClick={structuralUndoOnce} title="撤销结构操作（增删轨 / 加入组合 / 换素材 / 顺序）" aria-label="撤销结构操作"><Undo2 size={14} /></button><button className="workshop-structural-history" disabled={!available || !structuralCounts.redo} onClick={structuralRedoOnce} title="重做结构操作" aria-label="重做结构操作"><Redo2 size={14} /></button><button disabled={!available || !!busy || atCapacity} onClick={addSynth}><Plus size={14} />合成音效</button><button disabled={!available || !!busy || atCapacity} onClick={() => chooseFiles('add')}><FolderOpen size={14} />添加音频</button><button className="workshop-combination-play" disabled={!available || !includedCount || mixPending || !!busy} onClick={() => void previewCombination()}><Play size={14} />{mixPending ? '正在准备…' : '试听组合成品'}</button><button disabled={!available || !includedCount || mixPending || !!busy} onClick={() => void previewCombination(true)}>组合旁路</button></div></div>
          <div className="workshop-rack-footer"><span>已选 {includedCount} 组</span></div>
          <div className="workshop-mix-status" data-testid="workshop-mix-status" aria-busy={mixPending || analysisPending}><div><strong>{currentMixStatus?.bypass ? '组合旁路峰值' : '混音峰值'}</strong>{currentMixStatus ? <><span>{decibels(currentMixStatus.rawPeak)}</span><span>输出 {decibels(currentMixStatus.peak)} · {currentMixStatus.duration.toFixed(3)} s</span></> : (mixPending || analysisPending || currentMixFailure || mixStatus) ? <span>{mixPending || analysisPending ? '正在检查实际混音…' : currentMixFailure || '参数已更改，请重新检查'}</span> : null}</div>{currentMixStatus && <div className={`workshop-peak-track${currentMixStatus.attenuation < 1 ? ' is-high' : ''}`} role="meter" aria-label="混音峰值" aria-valuemin={0} aria-valuemax={1} aria-valuenow={Math.min(1, currentMixStatus.rawPeak)} aria-valuetext={decibels(currentMixStatus.rawPeak)}><span style={{ width: `${Math.min(100, currentMixStatus.rawPeak * 100)}%` }} /></div>}<div>{currentMixStatus && <span className={currentMixStatus.attenuation < 1 ? 'workshop-peak-reduction' : ''}>{currentMixStatus.attenuation < 1 ? `为保留输出余量，整体降低 ${(-20 * Math.log10(currentMixStatus.attenuation)).toFixed(1)} dB` : '无需降低整体音量'}</span>}<button disabled={!available || mixPending || analysisPending || !includedCount || !!busy || !!exportBusy || projectBusy} onClick={() => void previewCombination(false, false)}>检查混音</button></div></div>
          <div className="workshop-monitor-volume"><Param label="试听音量" value={Math.round(volume * 100)} min={0} max={100} step={1} unit="%" onChange={value => useStore.getState().setVolume(value / 100)} /></div>
        </section>
        {busy && <div className="workshop-job-status" role="status"><span>{busy}</span><button onClick={cancelImport}>取消读取</button></div>}
        <div className="workshop-layout">
        <div className={`workshop-library-slot${libraryOpen ? ' is-open' : ''}`} ref={libraryRef}><button className="workshop-library-toggle" aria-expanded={libraryOpen} aria-controls="workshop-library-content" onClick={() => setLibraryOpen(value => !value)}><FolderOpen size={17} /><strong>素材库</strong><span>{libraryOpen ? '收起' : '展开'}</span></button><div id="workshop-library-content"><WorkshopLibrary focusRequest={libraryFocus}
          onLibraryEdit={entry => void importAudio(undefined, entry)} onLibraryPreview={entry => void previewAudio({ kind: 'library', entry })} /></div></div>
        <div className="workshop-editor">
          <div className="workshop-track-list" role="group" aria-label="组合中的音效" data-tour="workshop-tracks">{workspace.tracks.map((track, index) => {
            const isCurrent = track.id === currentTrack.id, patch = track.history.present;
            return <article key={track.id} ref={node => { if (node) cardElements.current.set(track.id, node); else cardElements.current.delete(track.id); if (isCurrent) previewRef.current = node; }} className={`workshop-track workshop-preview workshop-panel${isCurrent ? ' is-active' : ''}`} data-testid="workshop-track" data-track-id={track.id} data-active={isCurrent} tabIndex={0} aria-label={`音效卡片 ${index + 1} ${patch.name}`} onFocusCapture={event => { if ((event.target as Element | null)?.closest?.('[data-no-track-select]')) return; if (track.id !== workspaceRef.current.activeId) chooseTrack(track.id); }} onClick={() => { if (track.id !== workspaceRef.current.activeId) chooseTrack(track.id); }} onKeyDown={event => { if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); chooseTrack(track.id); } }}>
              <div className="workshop-preview-top"><div className="workshop-sound-title"><span className="workshop-track-number">{String(index + 1).padStart(2, '0')}</span>{isCurrent ? <input aria-label="音效名称" maxLength={80} value={patch.name} onChange={event => set({ name: event.target.value })} /> : <button className="workshop-track-select" aria-label={`编辑音效 ${patch.name}`} aria-pressed={false} onClick={() => chooseTrack(track.id)}>{patch.name || '未命名音效'}</button>}<span className="workshop-note">{noteName(track.note)}</span></div>
                <div className="workshop-history">{isCurrent && <><button disabled={!available || !history.past.length} onClick={() => dispatch({ type: 'undo' })} aria-label="撤销参数"><Undo2 size={16} /></button><button disabled={!available || !history.future.length} onClick={() => dispatch({ type: 'redo' })} aria-label="重做参数"><Redo2 size={16} /></button><button disabled={!available} title="重置当前调音参数" onClick={() => applyPatch(p.mode === 'sample' && sample && asset ? cleanSamplePatch(DEFAULT_PATCH, asset.name, sample.duration, asset.origin) : structuredClone(DEFAULT_PATCH))}><RotateCcw size={14} /><span>重置</span></button></>}{isCurrent && <><button aria-label="上移音效" disabled={!available || index === 0} onClick={event => { event.stopPropagation(); updateWorkspace({ type: 'move', id: track.id, dir: -1 }); }}><ArrowUp size={13} /></button><button aria-label="下移音效" disabled={!available || index === workspace.tracks.length - 1} onClick={event => { event.stopPropagation(); updateWorkspace({ type: 'move', id: track.id, dir: 1 }); }}><ArrowDown size={13} /></button></>}<button data-no-track-select="" aria-label={`复制音效 ${patch.name}`} disabled={!available || atCapacity || !!busy} onClick={event => { event.stopPropagation(); copyTrack(track); }}><Copy size={14} /></button><button data-no-track-select="" className="workshop-track-delete" aria-label={`删除音效 ${patch.name}`} disabled={!available || workspace.tracks.length === 1} onClick={event => { event.stopPropagation(); cancelImport(); stopPreview(); player.current?.stopAll(); updateWorkspace({ type: 'remove', id: track.id }); }}><Trash2 size={14} /></button></div></div>
              {patch.target && <p className="workshop-export-target" data-testid="workshop-export-target">{patch.target}</p>}
              <TrackWaveform input={collectTrack(track)} cache={combinationCache} active={isCurrent} enabled={available} onState={onWaveState} />
              <div className="workshop-preview-bottom"><div className="workshop-transport"><button className="workshop-primary" disabled={!available || (isCurrent && !!renderError)} onClick={() => previewTrack(track)}><Play size={16} fill="currentColor" />试听成品</button><button disabled={!available || (isCurrent && !!renderError)} onClick={() => previewTrack(track, true)}>旁路效果</button></div><label data-no-track-select="" className="workshop-track-include" onClick={event => event.stopPropagation()}><HsbCheckbox data-no-track-select="" aria-label={`加入组合 ${patch.name}`} checked={track.included} onChange={event => { stopPreview(); player.current?.stopAll(); updateWorkspace({ type: 'include', id: track.id, value: event.target.checked }); }} />加入组合</label><div className="workshop-preview-meta"><span>{isCurrent ? sr : '44.1 kHz'} · PCM 16 bit</span><span>{isCurrent ? `${enabledCount ? `${enabledCount} 个效果器` : '干声'}${wave?.summary ? ` · 峰值 ${peak.toFixed(2)}` : ''}` : patch.effects.some(effect => effect.enabled) ? `${patch.effects.filter(effect => effect.enabled).length} 个效果器` : '干声'}</span></div></div>
              <div className="workshop-track-summary"><span>音量 {Math.round((patch.gain ?? 1) * 100)}%</span><span>{!patch.pan ? '声像居中' : `${patch.pan < 0 ? '左' : '右'} ${Math.round(Math.abs(patch.pan) * 100)}%`}</span><span>起始 {Math.round((patch.offset ?? 0) * 1000)} ms</span>{isCurrent && <span className="workshop-editing-badge">正在调整</span>}</div>
            </article>;
          })}</div>
        </div>


        </div>
        </div>
        <aside className="workshop-sidebar" aria-label="琴键与音效调整" data-testid="workshop-sidebar" data-tour="workshop-keyboard">
        <section className="workshop-keyboard workshop-panel" aria-labelledby="workshop-keyboard-title"><div className="workshop-keyboard-heading"><h2 id="workshop-keyboard-title"><Music2 size={17} />琴键</h2><p className="workshop-keyboard-target" title={p.name}><span>当前音效</span><strong>{p.name || '未命名音效'}</strong></p><div className="workshop-octave"><button disabled={base <= 24} aria-label="降低一个八度" onClick={() => setBase(base - 12)}>−</button><span>{noteName(base)} ~ {noteName(base + 24)}</span><button disabled={base >= 72} aria-label="升高一个八度" onClick={() => setBase(base + 12)}>＋</button></div><div className="workshop-midi"><button disabled={!available} title={midi.status} onClick={() => { setMidiRequested(true); void midiRef.current?.connect(); }}><Usb size={14} />{midi.connected ? '重新扫描 MIDI' : '连接 MIDI'}</button>{midi.devices.length > 0 && <AppSelect aria-label="MIDI 输入设备" value={midi.selected} onChange={event => midiRef.current?.select(event.target.value)}>{midi.devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}</AppSelect>}</div></div>
          {midiRequested && <p className="workshop-midi-status" role="status" title={midi.status}>{midi.status}</p>}
          <Piano base={base} notes={held} selected={selected} on={(id, note, velocity) => play(id, note, velocity)} off={id => player.current?.noteOff(id)} />
        </section>
        <section key={currentTrack.id} id="workshop-inspector" className="workshop-inspector workshop-panel" data-testid="workshop-inspector" data-track-id={currentTrack.id} aria-labelledby="workshop-inspector-title"><div className="workshop-inspector-heading"><h2 id="workshop-inspector-title"><SlidersHorizontal size={16} />音效调整</h2><strong title={p.name}>{p.name || '未命名音效'}</strong></div><div className="workshop-inspector-scroll" data-testid="workshop-inspector-scroll" role="region" aria-label="音效调整参数" tabIndex={0}>{inspector}</div></section>
        </aside>
        </div>
        <footer className="workshop-footer"><SampleCredits origin={p.mode === 'sample' ? asset?.origin : undefined} /><details className="workshop-license"><summary>Signalsmith Stretch · MIT</summary><pre>{STRETCH_LICENSE}</pre></details></footer>
      </div>
    </main>
  </div>;
}
