import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import * as prefs from '@/editor/editorModePrefs';
import { TOOL_RAIL_MODE_TOGGLE } from '@/editor/toolbarLayout';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController } from '@/editor/input/tools';

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

afterEach(() => vi.unstubAllGlobals());

it('round trips separate mode keys and defaults on unknown values', () => {
  const store = memory();
  for (const value of ['', 'objects!', 'invalid', 'null']) {
    store.setItem('hsb.editor.editMode.v1', value);
    store.setItem('hsb.editor.renderMode.v1', value);
    expect(prefs.loadEditorEditMode(store)).toBe('sound');
    expect(prefs.loadEditorRenderMode(store)).toBe(TOOL_RAIL_MODE_TOGGLE.defaultMode);
  }
  for (const edit of ['objects', 'sound'] as const) {
    for (const render of ['gameplay', 'editor'] as const) {
      prefs.saveEditorEditMode(edit, store);
      prefs.saveEditorRenderMode(render, store);
      expect(store.getItem('hsb.editor.editMode.v1')).toBe(edit);
      expect(store.getItem('hsb.editor.renderMode.v1')).toBe(render);
      expect(prefs.loadEditorEditMode(store)).toBe(edit);
      expect(prefs.loadEditorRenderMode(store)).toBe(render);
    }
  }
});

it('tolerates missing storage, blocked property access and failed reads or writes', () => {
  const deny = (): never => { throw new Error('blocked'); };
  vi.stubGlobal('localStorage', undefined);
  for (const store of [undefined, { getItem: deny, setItem: deny }]) {
    expect(prefs.loadEditorEditMode(store)).toBe('sound');
    expect(prefs.loadEditorRenderMode(store)).toBe('editor');
    prefs.saveEditorEditMode('objects', store);
    prefs.saveEditorRenderMode('gameplay', store);
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: deny });
  expect(prefs.loadEditorEditMode()).toBe('sound');
  expect(prefs.loadEditorRenderMode()).toBe('editor');
  prefs.saveEditorEditMode('objects');
  prefs.saveEditorRenderMode('gameplay');
});

it.each(['web', 'desktop'])('initializes %s controllers together and keeps forced sound mode temporary', end => {
  vi.stubGlobal('localStorage', memory());
  prefs.saveEditorEditMode('objects');
  prefs.saveEditorRenderMode('gameplay');
  const source = readFileSync(new URL(`../../../${end}/src/editor/EditorView.tsx`, import.meta.url), 'utf8');
  const file = ts.createSourceFile('EditorView.tsx', source, ts.ScriptTarget.Latest, true);
  const names = ['editMode', 'editModeRef', 'history', 'placement', 'renderMode', 'renderModeRef', 'setEditMode', 'setRenderMode'];
  const declarations: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node)) {
      const name = ts.isArrayBindingPattern(node.name) ? node.name.elements[0].getText(file) : node.name.getText(file);
      if (names.includes(name)) declarations.push('const ' + node.getText(file) + ';');
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  const scope = {
    ...prefs, TOOL_RAIL_MODE_TOGGLE, EditorHistory, PlacementController, beatmap: new EditorBeatmap(createEmptyBeatmapData()),
    useState: (init: unknown) => [typeof init === 'function' ? init() : init, vi.fn()], useRef: (current: unknown) => ({ current }),
    cancelTimelineGestureRef: { current: vi.fn() }, liveReadOnlyRef: { current: false },
    setDsPopoverOpen: vi.fn(), setAltDsMode: vi.fn(), dragDistanceInfoRef: { current: null }, setToolState: vi.fn(),
    toast: { info: vi.fn() }, liveReadOnlyMessage: vi.fn(),
  };
  const js = ts.transpileModule(declarations.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const view = new Function(...Object.keys(scope), js + 'return { ' + names.join(',') + ' };')(...Object.values(scope));
  expect([view.editMode, view.editModeRef.current, view.placement.editMode]).toEqual(['objects', 'objects', 'objects']);
  expect(view.history).toHaveProperty('objectEditingEnabled', true);
  expect([view.renderMode, view.renderModeRef.current]).toEqual(['gameplay', 'gameplay']);
  view.history.setReadOnly(true, 'live');
  view.setEditMode('sound');
  expect(view.placement.editMode).toBe('sound');
  expect(view.history).toHaveProperty('objectEditingEnabled', false);
  view.setEditMode('objects');
  expect(view.editModeRef.current).toBe('sound');
  expect(prefs.loadEditorEditMode()).toBe('objects');
  view.history.setReadOnly(false, 'live');
  view.setEditMode('sound');
  view.setRenderMode('editor');
  expect(prefs.loadEditorEditMode()).toBe('sound');
  expect(prefs.loadEditorRenderMode()).toBe('editor');
});
