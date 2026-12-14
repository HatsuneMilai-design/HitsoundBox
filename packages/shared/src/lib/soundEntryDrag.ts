/** 拖拽数据类型（dataTransfer.setData 的 format）。 */
export const SOUND_ENTRY_DRAG_TYPE = 'application/x-osl-sound-entry';

export interface SoundEntryDragPayload {
  entryKey: string;
  name: string;
}

export function encodeSoundEntryDrag(payload: SoundEntryDragPayload): string {
  return JSON.stringify({ entryKey: payload.entryKey, name: payload.name });
}

export function decodeSoundEntryDrag(text: string): SoundEntryDragPayload | null {
  try {
    const v = JSON.parse(text) as Partial<SoundEntryDragPayload>;
    if (typeof v?.entryKey !== 'string' || v.entryKey === '' || typeof v.name !== 'string') return null;
    return { entryKey: v.entryKey, name: v.name };
  } catch {
    return null;
  }
}

