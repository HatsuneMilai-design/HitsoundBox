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
    const target = {
      addEventListener(type: string, listener: typeof fire) {
        if (type === 'keydown') fire = listener;
      },
    };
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

describe('live-pen hold', () => {
  function setup(accepted = true) {
    const target = new EventTarget();
    const manager = new ShortcutManager();
    const start = vi.fn(() => accepted);
    const end = vi.fn();
    const toggle = vi.fn();
    let suspended = false;
    const dispose = attachEditorShortcuts(target as Window, manager, {
      onLivePenHoldStart: start, onLivePenHoldEnd: end, onToggleLivePen: toggle,
    }, { isSuspended: () => suspended });
    function fire(type: 'keydown' | 'keyup' | 'blur', init: KeyboardEventInit = {}) {
      const event = Object.assign(new Event(type, { cancelable: true }), {
        key: 'b', code: 'KeyB', ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...init,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }
    return { fire, manager, start, end, toggle, dispose, suspend: () => { suspended = true; } };
  }

  it('只响应首次按下，松键一次结束，不再走旧的 toggle', () => {
    const { fire, start, end, toggle } = setup();
    expect(fire('keydown')).toBe(true);
    expect(fire('keydown', { repeat: true })).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    fire('keyup', { key: 'x', code: 'KeyX' });
    expect(end).not.toHaveBeenCalled();
    fire('keyup', { key: 'B', code: '' });
    fire('keyup');
    expect(end).toHaveBeenCalledOnce();
  });

  it('挂起后即使字符发生变化也按原物理键释放', () => {
    const { fire, end, suspend } = setup();
    fire('keydown');
    suspend();
    fire('keyup', { key: 'β', code: 'KeyB' });
    expect(end).toHaveBeenCalledOnce();
  });

  it('自定义 Ctrl+B 先松 Ctrl 就结束，不等 B 抬起', () => {
    const { fire, manager, end } = setup();
    expect(manager.setBinding('bookmark-add', { key: 'F13' }).ok).toBe(true);
    expect(manager.setBinding('live-pen', { key: 'b', ctrl: true }).ok).toBe(true);
    expect(fire('keydown', { ctrlKey: true })).toBe(true);
    fire('keyup', { key: 'Control', code: 'ControlLeft' });
    expect(end).toHaveBeenCalledOnce();
    fire('keyup');
    expect(end).toHaveBeenCalledOnce();
  });

  it('失焦和解绑分别释放一次，解绑后不再响应', () => {
    const { fire, dispose, start, end } = setup();
    fire('keydown');
    fire('blur');
    fire('keyup');
    expect(end).toHaveBeenCalledOnce();
    fire('keydown');
    dispose();
    fire('keydown');
    fire('keyup');
    expect(start).toHaveBeenCalledTimes(2);
    expect(end).toHaveBeenCalledTimes(2);
  });

  it('拒绝开启时保留默认行为且不登记释放', () => {
    const { fire, start, end, dispose } = setup(false);
    expect(fire('keydown')).toBe(false);
    expect(start).toHaveBeenCalledOnce();
    fire('keyup');
    fire('blur');
    dispose();
    expect(end).not.toHaveBeenCalled();
  });
});
