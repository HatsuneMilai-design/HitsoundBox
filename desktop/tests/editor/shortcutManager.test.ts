import { describe, expect, it, vi } from 'vitest';
import { attachEditorShortcuts, formatBindings, ShortcutManager } from '@/editor/input/shortcutManager';

describe('保存到云端', () => {
  const chord = { key: 's', ctrlKey: true, metaKey: false, shiftKey: false, altKey: true };

  it('区分保存、云端保存和缩放，保留桌面 Additions 键位', () => {
    const m = new ShortcutManager();
    expect(m.matchEvent(chord)).toBe('save-cloud');
    const mac = { ...chord, ctrlKey: false, metaKey: true };
    expect(m.matchEvent(mac)).toBe('save-cloud');
    expect(m.matchEvent({ ...mac, key: 'ß', code: 'KeyS' })).toBe('save-cloud');
    expect(formatBindings(m.getBindings('save-cloud'))).toBe('Ctrl+Alt+S');
    const ctrl = { ...chord, altKey: false };
    expect(m.matchEvent(ctrl)).toBe('save');
    expect(m.matchEvent({ ...ctrl, shiftKey: true })).toBe('scale-popover');
    expect(m.matchEvent({ ...ctrl, key: 'q' })).toBe('addition-bank-auto');
    expect(m.matchEvent({ ...ctrl, ctrlKey: false })).not.toBe('save-cloud');
    expect(m.matchEvent({ ...chord, ctrlKey: false })).not.toBe('save-cloud');
    expect(m.matchEvent({ ...chord, shiftKey: true })).not.toBe('save-cloud');
  });

  it('只在编辑器激活时上传一次', () => {
    let fire!: (event: Partial<KeyboardEvent>) => void;
    const target = { addEventListener: (_: string, listener: typeof fire) => { fire = listener; } };
    const onSaveCloud = vi.fn();
    const preventDefault = vi.fn();
    let suspended = false;
    attachEditorShortcuts(target as unknown as Window, new ShortcutManager(), { onSaveCloud }, {
      isSuspended: () => suspended,
    });
    fire({ ...chord, preventDefault });
    expect(onSaveCloud).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledOnce();
    fire({ ...chord, preventDefault, repeat: true });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    fire({ ...chord, preventDefault, target: { tagName: 'TEXTAREA' } as HTMLTextAreaElement });
    suspended = true;
    fire({ ...chord, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(onSaveCloud).toHaveBeenCalledOnce();
  });
});
