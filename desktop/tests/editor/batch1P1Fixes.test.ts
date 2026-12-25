import { readFileSync } from 'node:fs';
import { createElement, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { SaveTargetDialog } from '@/editor/SaveTargetDialog';
import {
  createEditorFlushRequests, emitDesktopHostMessage, respondToEditorFlush, subscribeDesktopHostMessages,
} from '@/lib/desktopBridge';

vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: vi.fn(() => null),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('renders the save overlay on document.body above the exit and update overlays', () => {
  const dialog = createElement(SaveTargetDialog, {
    mapName: 'map', sourceFolderPath: 'D:/map', onSelect: vi.fn(), onCancel: vi.fn(),
  });
  renderToStaticMarkup(dialog);
  expect(createPortal).not.toHaveBeenCalled();
  const body = {};
  vi.stubGlobal('document', { body });
  renderToStaticMarkup(dialog);
  expect(createPortal).toHaveBeenCalledOnce();
  const [overlay, container] = vi.mocked(createPortal).mock.calls[0];
  expect(container).toBe(body);
  expect((overlay as ReactElement<{ className: string }>).props.className.split(' ')).toContain('z-[200]');
});

it('expires only discard at 4s and cancels only the unanswered save at 60s', async () => {
  vi.useFakeTimers();
  const requests = createEditorFlushRequests();
  const ids: unknown[] = [];
  const cancel = vi.fn();
  const off = subscribeDesktopHostMessages(msg => ids.push(msg.requestId), ['flushBeforeClose']);
  const offCancel = subscribeDesktopHostMessages(cancel, ['cancelSaveTargetPrompt']);
  try {
    const save = requests.request(true);
    const discard = requests.request(false);
    const completed = requests.request(true);
    const settled = vi.fn();
    void save.then(settled);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await discard).toBe(false);
    expect(settled).not.toHaveBeenCalled();
    requests.acknowledge(ids[2], true);
    expect(await completed).toBe(true);
    await vi.advanceTimersByTimeAsync(55_999);
    expect(settled).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await save).toBe(false);
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ type: 'cancelSaveTargetPrompt', requestId: ids[0] });
  } finally { off(); offCancel(); }
});

it('never replays a timeout into a newly mounted editor', async () => {
  emitDesktopHostMessage({ type: 'cancelSaveTargetPrompt', requestId: 1 });
  const late = vi.fn();
  const off = subscribeDesktopHostMessages(late, ['cancelSaveTargetPrompt']);
  try {
    await Promise.resolve();
    expect(late).not.toHaveBeenCalled();
  } finally { off(); }
});

// Exercise the real callbacks in isolation, as in liveSnapshotRace.test.ts.
function runCallback(source: string, scope: Record<string, unknown>, result: string) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  return new Function(...Object.keys(scope), outputText + 'return ' + result)(...Object.values(scope));
}

it.each(['DesktopExitOverlay', 'UpdateModal'])('%s leaves Escape to the topmost save dialog', component => {
  const source = readFileSync(new URL(`../../src/desktop/${component}.tsx`, import.meta.url), 'utf8');
  const start = source.indexOf('const onKeyDown = ');
  let dialogOpen = true;
  const onKeyDown = runCallback(source.slice(start, source.indexOf('window.addEventListener', start)), {
    document: { querySelector: (selector: string) => dialogOpen && selector === '[data-testid="save-target-dialog"]' },
    closingBusy: true, flushing: true, status: 'available',
  }, 'onKeyDown');
  const event = { key: 'Escape', preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
  onKeyDown(event);
  expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
  expect(event.preventDefault).not.toHaveBeenCalled();
  dialogOpen = false;
  onKeyDown(event);
  expect(event.stopImmediatePropagation).toHaveBeenCalledOnce();
  expect(event.preventDefault).toHaveBeenCalledOnce();
});

it.each([false, true])('waits for workshop persistence before touching the editor (save=%s)', async save => {
  const source = readFileSync(new URL('../../src/desktop/DesktopShell.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const flushAllBeforeExitOrUpdate = ');
  const request = vi.fn(async () => true);
  const setEditorDirty = vi.fn();
  let editorDirty = true;
  let finish!: (ok: boolean) => void;
  const workshop = new Promise<boolean>(resolve => { finish = resolve; });
  const flush = runCallback(source.slice(start, source.indexOf('const executeFlushAndClose', start)), {
    useCallback: (fn: unknown) => fn, useDesktopStore: { getState: () => ({ editorDirty }) },
    editorFlush: { request }, setEditorDirty, toast: { error: vi.fn() },
    flushWorkshopDraftIfMounted: vi.fn().mockReturnValueOnce(workshop).mockResolvedValue(true),
  }, 'flushAllBeforeExitOrUpdate');
  const pending = flush(save);
  expect.soft(request).not.toHaveBeenCalled();
  finish(false);
  expect(await pending).toBe(false);
  expect(request).not.toHaveBeenCalled();
  expect(setEditorDirty).not.toHaveBeenCalled();
  // A concurrent close request can be rejected while a save is still in progress.
  request.mockResolvedValueOnce(false);
  expect(await flush(save)).toBe(false);
  expect(setEditorDirty).not.toHaveBeenCalled();
  request.mockClear();
  // The editor becomes dirty while the shell awaits the workshop acknowledgement.
  editorDirty = false;
  const retry = flush(save);
  editorDirty = true;
  expect(await retry).toBe(true);
  expect(request).toHaveBeenCalledExactlyOnceWith(save);
  expect(setEditorDirty).toHaveBeenCalledExactlyOnceWith(false);
});

function mountFlushListener(flushMidi = async () => true, options?: { historyDirty?: boolean; midiDirty?: boolean }) {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const state = source.slice(source.indexOf('const [saveTargetPrompt,'), source.indexOf('const [localLeaveBusy,'));
  const choose = source.slice(source.indexOf('chooseLocalSaveTarget:'), source.indexOf('saveLocalFolder: async'));
  const start = source.indexOf('return subscribeDesktopHostMessages(');
  const listener = source.slice(start, source.indexOf('}, [player, auditioner, discardUnsavedRef', start));
  const postMessage = vi.fn();
  vi.stubGlobal('window', { hitsoundboxDesktop: { postMessage } });
  const history = { dirty: options?.historyDirty ?? true, markSaved: vi.fn() };
  const midiDirtyRef = { current: options?.midiDirty ?? false };
  const setDirty = vi.fn();
  const setPrompt = vi.fn();
  const autosave = { cancel: vi.fn(), trigger: vi.fn() };
  const off = runCallback(state + 'const ops = {' + choose + '};' +
    'const saveNowRef = { current: async () => Boolean(await ops.chooseLocalSaveTarget({})) };' +
    'const subscribe = () => { ' + listener + ' };', {
    useState: () => [null, setPrompt], useRef: (current: unknown) => ({ current }),
    useCallback: (fn: unknown) => fn, subscribeDesktopHostMessages, respondToEditorFlush, history, setDirty,
    autosaveRef: { current: autosave }, flushMidiTrackRef: { current: flushMidi }, midiDirtyRef,
  }, 'subscribe()');
  return { off, setPrompt, postMessage, history, setDirty, autosave, midiDirtyRef };
}

it('cancels only the matching pending choice, reports failure and keeps the editor dirty', async () => {
  const { off, setPrompt, postMessage, history, setDirty, autosave } = mountFlushListener();
  try {
    emitDesktopHostMessage({ type: 'flushBeforeClose', save: true, requestId: 17 });
    await vi.waitFor(() => expect(setPrompt).toHaveBeenCalledOnce());
    emitDesktopHostMessage({ type: 'cancelSaveTargetPrompt', requestId: 16 });
    expect(setPrompt).toHaveBeenCalledOnce();
    emitDesktopHostMessage({ type: 'cancelSaveTargetPrompt', requestId: 17 });
    expect(setPrompt).toHaveBeenLastCalledWith(null);
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'flushBeforeCloseDone', requestId: 17, ok: false,
    }));
    expect(history.markSaved).not.toHaveBeenCalled();
    expect(setDirty).not.toHaveBeenCalled();
    expect(autosave.trigger).toHaveBeenCalledOnce();
  } finally { off(); }
});

it('restores autosave on timeout during MIDI persistence without opening a late prompt', async () => {
  let finish!: (ok: boolean) => void;
  const midi = new Promise<boolean>(resolve => { finish = resolve; });
  const { off, setPrompt, postMessage, autosave } = mountFlushListener(() => midi);
  try {
    emitDesktopHostMessage({ type: 'flushBeforeClose', save: true, requestId: 18 });
    emitDesktopHostMessage({ type: 'cancelSaveTargetPrompt', requestId: 18 });
    finish(true);
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'flushBeforeCloseDone', requestId: 18, ok: false,
    }));
    expect(setPrompt).not.toHaveBeenCalled();
    expect(autosave.trigger).toHaveBeenCalledOnce();
  } finally { off(); }
});

it.each([null, { target: 'client', dontRemindThisMap: false }])('keeps the first user choice on a late timeout (%j)', async choice => {
  const { off, setPrompt, postMessage } = mountFlushListener();
  try {
    emitDesktopHostMessage({ type: 'flushBeforeClose', save: true, requestId: 19 });
    await vi.waitFor(() => expect(setPrompt).toHaveBeenCalledOnce());
    setPrompt.mock.calls[0][0].resolve(choice);
    emitDesktopHostMessage({ type: 'cancelSaveTargetPrompt', requestId: 19 });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'flushBeforeCloseDone', requestId: 19, ok: choice !== null,
    }));
    expect(setPrompt).toHaveBeenCalledTimes(2);
    expect(setPrompt).toHaveBeenLastCalledWith(null);
  } finally { off(); }
});

it('A08: MIDI-only dirty flushBeforeClose(save=true) still invokes saveNowRef after flushing MIDI', async () => {
  const flushMidi = vi.fn(async () => true);
  const { off, setPrompt, postMessage } = mountFlushListener(flushMidi, {
    historyDirty: false,
    midiDirty: true,
  });
  try {
    emitDesktopHostMessage({ type: 'flushBeforeClose', save: true, requestId: 21 });
    await vi.waitFor(() => expect(setPrompt).toHaveBeenCalledOnce());
    expect(flushMidi).toHaveBeenCalledOnce();
    setPrompt.mock.calls[0][0].resolve({ target: 'client', dontRemindThisMap: false });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'flushBeforeCloseDone', requestId: 21, ok: true,
    }));
  } finally { off(); }
});

it('A07: double-dirty workshop failure offers discard exit and destroyWindow rejection unlocks closingInProgressRef', async () => {
  const source = readFileSync(new URL('../../src/desktop/DesktopShell.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const flushAllBeforeExitOrUpdate = ');
  const end = source.indexOf('useEffect(() => {\n    if (!isTauriRuntime()) return;\n    return registerFrontendOtaReloadFlush', start);
  const request = vi.fn(async () => true);
  const setEditorDirty = vi.fn();
  const setClosingAction = vi.fn();
  const setExitPromptMode = vi.fn();
  const closingInProgressRef = { current: false };
  const warning = vi.fn();
  const error = vi.fn();
  const destroyWindow = vi.fn()
    .mockRejectedValueOnce(new Error('native destroy failed'))
    .mockResolvedValueOnce(undefined);
  const flushWorkshopDraftIfMounted = vi.fn(async () => false);

  const executeFlushAndClose = runCallback(source.slice(start, end), {
    useCallback: (fn: unknown) => fn,
    useDesktopStore: { getState: () => ({ editorDirty: true, editorRevision: 1 }) },
    editorFlush: { request },
    setEditorDirty,
    setClosingAction,
    setExitPromptMode,
    closingInProgressRef,
    destroyWindow,
    flushWorkshopDraftIfMounted,
    toast: { warning, error },
  }, 'executeFlushAndClose');

  // 1. Discard exit fails workshop flush -> offers explicit discard-workshop toast action
  await executeFlushAndClose(false);
  expect(closingInProgressRef.current).toBe(false);
  expect(destroyWindow).not.toHaveBeenCalled();
  expect(warning).toHaveBeenCalledOnce();

  // 2. Clicking the discard-workshop action proceeds, hits destroyWindow rejection, and STILL unlocks closingInProgressRef
  const action = warning.mock.calls[0][1].action as { onClick(): void };
  action.onClick();
  await vi.waitFor(() => expect(destroyWindow).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(closingInProgressRef.current).toBe(false));
  expect(error).toHaveBeenCalled();

  // 3. Subsequent close succeeds instead of staying deadlocked
  await executeFlushAndClose(false, true);
  expect(destroyWindow).toHaveBeenCalledTimes(2);
  expect(closingInProgressRef.current).toBe(false);
});
