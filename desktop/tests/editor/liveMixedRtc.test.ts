import { afterEach, expect, it, vi } from 'vitest';
import { LiveSession, type LiveSessionCallbacks } from '@/editor/live/liveSession';
import type { LiveBrushPayload, LiveEphemeralMessage, LiveParticipant } from '@/editor/live/protocol';
import { createCircle } from '@/editor/objects/hitObject';

afterEach(() => { vi.restoreAllMocks(); });

function viewer() {
  const session = new LiveSession({} as LiveSessionCallbacks);
  const peer = (clientId: string): LiveParticipant => ({
    clientId, username: clientId, color: '#123456', isHost: clientId === 'host', isGuest: false,
    osuId: 1, canEdit: true, timeMs: 0, isPlaying: false, rate: 1, followClientId: null,
  });
  const self = peer('self'), author = peer('author');
  const participants = [self, peer('host'), author, { ...peer('other'), color: '#abcdef' }];
  const room = { hostClientId: 'host', hostUsername: 'host', hostConnected: true, hostGraceUntil: null,
    allowViewerDraw: true, allowAllEdit: true };
  session['emitUi']({ self, room, participants, phase: 'connected' });
  const connect = () => {
    session['initRtcMesh'](self, participants);
    vi.spyOn(session['rtc']!, 'isPeerOpen').mockImplementation(id => id === 'host');
  };
  connect();
  const rtc = (payload: LiveEphemeralMessage) => session['rtc']!['opts'].onMessage('host', payload);
  const ws = (payload: LiveEphemeralMessage) => session['handleServerMessage']({ type: 'ephemeral', payload });
  const presence = (timeMs: number, from = 'author'): LiveEphemeralMessage => ({
    kind: 'presence', from, timeMs, isPlaying: false, rate: 1, area: null, cursor: null,
    followClientId: null, selectedIds: [],
  });
  const brush = (x: number, from = 'author'): LiveBrushPayload => ({
    kind: 'brush', from, strokeId: 's', timeMs: 100, phase: 'move', color: '#123456', points: [[x, 2]],
  });
  const preview = { kind: 'preview' as const, from: 'author', mapId: 'm',
    objects: [createCircle({ id: 'a', time: 100, x: 0, y: 0 })] };
  return { session, author, connect, rtc, ws, presence, brush, preview, overlay: session.overlay };
}

it('keeps WS-only presence, brush and preview live alongside an RTC peer', () => {
  const { rtc, ws, presence, brush, preview, overlay } = viewer();
  rtc(presence(15, 'other'));
  ws(presence(10));
  ws(presence(20));
  ws(brush(1));
  ws(preview);
  expect.soft(overlay.cursors.get('author')?.timeMs).toBe(20);
  expect.soft(overlay.strokes.get('author:s')?.points).toEqual([[1, 2]]);
  expect(overlay.previews.get('author')?.objects).toEqual(preview.objects);
});

it('suppresses recent RTC copies per author, then resumes WS after fallback', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const { rtc, ws, presence, preview, overlay } = viewer();
  rtc(presence(12));
  rtc(preview);
  ws(presence(10));
  ws({ ...preview, objects: null });
  expect(overlay.cursors.get('author')?.timeMs).toBe(12);
  expect(overlay.previews.has('author')).toBe(true);
  clock.mockReturnValue(1700);
  ws(presence(35));
  ws({ ...preview, objects: null });
  expect(overlay.cursors.get('author')?.timeMs).toBe(35);
  expect(overlay.previews.has('author')).toBe(false);
});

it('drops delayed duplicate brush points but keeps distinct increments and bounds history', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const { rtc, ws, brush, overlay } = viewer();
  rtc(brush(1));
  ws(brush(1));
  ws(brush(2));
  clock.mockReturnValue(1700);
  ws(brush(1));
  expect.soft(overlay.strokes.get('author:s')?.points).toEqual([[1, 2], [2, 2]]);
  for (let i = 3; i < 150; i++) rtc(brush(i));
  clock.mockReturnValue(3400);
  ws(brush(1));
  expect(overlay.strokes.get('author:s')?.points.at(-1)).toEqual([1, 2]);
});

it('applies a WS increment once when RTC relays the same points later', () => {
  const { rtc, ws, brush, overlay } = viewer();
  const packet = brush(1);
  packet.points.push([3, 4]);
  ws(packet);
  rtc(structuredClone(packet));
  ws(structuredClone(packet));
  expect([...overlay.strokes.values()][0].points).toEqual([[1, 2], [3, 4]]);
});

it.each(['ws', 'rtc'] as const)('keeps repeated identical taps on %s', channel => {
  const v = viewer();
  v[channel](v.brush(1));
  v[channel](v.brush(1));
  expect([...v.overlay.strokes.values()][0].points).toEqual([[1, 2], [1, 2]]);
});

it('isolates the same stroke ID by author and expires old signatures', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const { rtc, ws, brush, overlay } = viewer();
  rtc(brush(1));
  ws({ ...brush(1, 'other'), color: '#abcdef' });
  expect(overlay.strokes.size).toBe(2);
  expect(overlay.strokes.get('author:s')).toMatchObject({ from: 'author', color: '#123456', points: [[1, 2]] });
  expect(overlay.strokes.get('other:s')).toMatchObject({ from: 'other', color: '#abcdef', points: [[1, 2]] });
  clock.mockReturnValue(6000);
  ws(brush(1));
  expect(overlay.strokes.get('author:s')?.points).toHaveLength(2);
  expect(overlay.strokes.get('other:s')?.points).toHaveLength(1);
});

it('suppresses an RTC brush replayed over WS after the peer disconnects', () => {
  const { session, rtc, ws, brush, overlay } = viewer();
  rtc(brush(1));
  vi.mocked(session['rtc']!.isPeerOpen).mockReturnValue(false);
  ws(brush(1));
  expect(overlay.strokes.get('author:s')?.points).toEqual([[1, 2]]);
});

it.each(['reset', 'leave'])('resets presence on %s and retains brush signatures only across mesh resets', action => {
  const { session, author, connect, rtc, ws, presence, brush, overlay } = viewer();
  rtc(presence(10));
  rtc(brush(1));
  if (action === 'reset') connect();
  else {
    session['handleServerMessage']({ type: 'participant-left', clientId: author.clientId });
    session['handleServerMessage']({ type: 'participant-joined', participant: author });
  }
  ws(presence(20));
  ws(brush(1));
  expect(overlay.cursors.get('author')?.timeMs).toBe(20);
  expect(overlay.strokes.get('author:s')?.points).toHaveLength(action === 'reset' ? 1 : 2);
});

it('keeps local pen updates separate from a remote stroke with the same ID', () => {
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  const { session, ws, brush, overlay } = viewer();
  const strokeId = session.startBrushStroke(1, 2, 100)!;
  ws({ ...brush(9), strokeId });
  session.appendBrushPoint(strokeId, 5, 6);
  session.endBrushStroke(strokeId);
  expect(overlay.strokes.get('self:' + strokeId)).toMatchObject({ points: [[1, 2], [5, 6]], finishedAt: 1000 });
  expect(overlay.strokes.get('author:' + strokeId)).toMatchObject({ points: [[9, 2]], finishedAt: null });
});
