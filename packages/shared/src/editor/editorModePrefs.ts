import type { EditorEditMode } from './input/tools';
import type { RenderMode } from './playfield/objectRenderer';

export const EDIT_MODE_STORAGE_KEY = 'hsb.editor.editMode.v1';
export const RENDER_MODE_STORAGE_KEY = 'hsb.editor.renderMode.v1';

type Reader = Pick<Storage, 'getItem'>;
type Writer = Pick<Storage, 'setItem'>;

function read(key: string, storage?: Reader) {
  try { return (storage ?? globalThis.localStorage)?.getItem(key); }
  catch { return null; }
}

function write(key: string, value: string, storage?: Writer) {
  try { (storage ?? globalThis.localStorage)?.setItem(key, value); }
  catch { return; }
}

export function loadEditorEditMode(storage?: Reader): EditorEditMode {
  return read(EDIT_MODE_STORAGE_KEY, storage) === 'objects' ? 'objects' : 'sound';
}

export function saveEditorEditMode(mode: EditorEditMode, storage?: Writer): void {
  write(EDIT_MODE_STORAGE_KEY, mode, storage);
}

export function loadEditorRenderMode(storage?: Reader): RenderMode {
  return read(RENDER_MODE_STORAGE_KEY, storage) === 'gameplay' ? 'gameplay' : 'editor';
}

export function saveEditorRenderMode(mode: RenderMode, storage?: Writer): void {
  write(RENDER_MODE_STORAGE_KEY, mode, storage);
}
