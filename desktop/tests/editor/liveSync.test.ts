import { describe, expect, it, vi } from 'vitest';
import { LiveSession } from '@/editor/live/liveSession';

describe('LiveSession 画笔模式', () => {
  const room = {
    hostClientId: 'host', hostUsername: 'Host', hostConnected: true, hostGraceUntil: null,
    allowAllEdit: false, allowViewerDraw: true,
  };

  function viewer() {
    const session = new LiveSession({
      onRemoteMapSnapshot: vi.fn(), onRemoteOp: vi.fn(), onRemoteAudio: vi.fn(),
      onRemoteBackground: vi.fn(), onRemoteEmbeddedSample: vi.fn(),
      onFollowPlaybackSync: () => true, onReadOnlyChange: vi.fn(), onToast: vi.fn(),
    });
    expect(session.beginPenHold()).toBe('ignored');
    session['emitUi']({ phase: 'connected', code: 'room', room });
    return session;
  }

  it('按住临时启用，重复开始幂等，松手关闭', () => {
    const session = viewer();
    const changed = vi.fn();
    session.subscribe(changed);
    expect(session.beginPenHold()).toBe('held');
    expect(session.beginPenHold()).toBe('held');
    expect(session.getPenMode()).toBe('hold');
    expect(session.getSnapshot().penActive).toBe(true);
    session.endPenHold();
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('点击可将临时画笔转为常驻，松键不关闭，再次点击关闭', () => {
    const session = viewer();
    session.beginPenHold();
    const snapshot = session.getSnapshot();
    session.togglePen();
    session.endPenHold();
    expect(session.getPenMode()).toBe('pinned');
    expect(session.getSnapshot()).toBe(snapshot);
    session.togglePen();
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
  });

  it('B 关闭常驻，随后松键不重开，也不关闭期间重新点击开启的常驻', () => {
    const session = viewer();
    session.togglePen();
    expect(session.getPenMode()).toBe('pinned');
    expect(session.beginPenHold()).toBe('dismissed');
    expect(session.getPenMode()).toBe('off');
    session.endPenHold();
    expect(session.getSnapshot().penActive).toBe(false);
    session.togglePen();
    expect(session.beginPenHold()).toBe('dismissed');
    session.togglePen();
    session.endPenHold();
    expect(session.getPenMode()).toBe('pinned');
    expect(session.getSnapshot().penActive).toBe(true);
  });

  it('切换难度、断线重连都会在通知前清除画笔状态', () => {
    const session = viewer();
    session.subscribe(() => {
      expect(session.getSnapshot().penActive).toBe(session.getPenMode() !== 'off');
    });
    session.beginPenHold();
    session['emitUi']({ viewingDifficultyId: 'other' });
    expect(session.getPenMode()).toBe('off');
    session.togglePen();
    expect(session.getPenMode()).toBe('pinned');
    session['emitUi']({ phase: 'reconnecting' });
    expect(session.getPenMode()).toBe('off');
  });

  it.each(['hold', 'pinned'])('Esc 与房主撤销权限均重置 %s', (mode) => {
    const session = viewer();
    const open = () => mode === 'hold' ? session.beginPenHold() : session.togglePen();
    open();
    session.setPenActive(false);
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
    open();
    session['handleServerMessage']({ type: 'room-settings', room: { ...room, allowViewerDraw: false } });
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
    expect(session.beginPenHold()).toBe('ignored');
  });
});
