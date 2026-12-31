import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PATCH } from '@/workshop/model';
import { hydrateWorkspace } from '@/workshop/hydrate';
import type { WorkspaceDraft } from '@/workshop/storage';
const decode = vi.hoisted(() => vi.fn());
vi.mock('@shared/workshop/render', () => ({ decodeSample: decode }));
const context = {} as BaseAudioContext;
const buffer = (length = 4410): AudioBuffer => ({ length, numberOfChannels: 2, duration: length / 44100 } as AudioBuffer);
const makeDraft = (shared = true): WorkspaceDraft => {
  const blob = new Blob(['audio']);
  return { version: 2, name: '恢复工程', activeId: 'b', tracks: ['a', 'b'].map((id, i) => ({ id, patch: { ...DEFAULT_PATCH, gain: .5 + i, offset: i * .25, pan: i ? .6 : -.5 }, sample: { name: id + '.wav', blob: shared ? blob : new Blob([id]), origin: { kind: 'drum', packId: 'black-pearl', file: id + '.wav' } }, note: 60 + i, included: !i })) };
};
beforeEach(() => { decode.mockReset(); });
describe('完整工程的准备后恢复', () => {
  it('同一原Blob只解码一次，复制组共享buffer但保留独立参数、历史、音高和选择', async () => {
    const decoded = buffer(); decode.mockResolvedValue(decoded); const draft = makeDraft();
    const state = await hydrateWorkspace(draft, context);
    expect(decode).toHaveBeenCalledOnce(); expect(decode).toHaveBeenCalledWith(context, draft.tracks[0].sample!.blob, 30);
    expect(state.tracks[0].buffer).toBe(decoded); expect(state.tracks[1].buffer).toBe(decoded);
    expect(state.tracks[0].history).not.toBe(state.tracks[1].history); expect(state.tracks[1].history.present.offset).toBe(.25); expect(state.tracks[1].history.present.pan).toBe(.6);
    expect(state.activeId).toBe('b'); expect(state.tracks[0].included).toBe(true); expect(state.tracks[1].note).toBe(61);
  });
  it('本机容错恢复保留损坏素材的原Blob与全部参数，不悄悄删组；共享坏源只报一次', async () => {
    const failure = new Error('decode failed'); decode.mockRejectedValue(failure); const draft = makeDraft(), report = vi.fn();
    const state = await hydrateWorkspace(draft, context, { onDecodeError: report });
    expect(decode).toHaveBeenCalledOnce(); expect(report).toHaveBeenCalledOnce(); expect(report).toHaveBeenCalledWith(failure);
    expect(state.tracks).toHaveLength(2); expect(state.tracks.every(t => t.buffer === null)).toBe(true);
    expect(state.tracks[0].sample?.blob).toBe(draft.tracks[0].sample?.blob); expect(state.tracks[1].history.present.gain).toBe(1.5);
  });
  it('云工程严格模式第二个素材失败时不返回半份状态，也不修改传入的创作或触发提交', async () => {
    decode.mockResolvedValueOnce(buffer()).mockRejectedValueOnce(new Error('second failed'));
    const draft = makeDraft(false), before = draft.tracks.map(t => JSON.stringify(t.patch)), commit = vi.fn();
    await expect(hydrateWorkspace(draft, context).then(commit)).rejects.toThrow('second failed');
    expect(commit).not.toHaveBeenCalled(); expect(draft.tracks.map(t => JSON.stringify(t.patch))).toEqual(before); expect(draft.tracks.every(t => !Object.hasOwn(t, 'buffer'))).toBe(true);
  });
  it('解码期间取消或身份变化即使底层迟到完成，也不能降格成容错成功或原子替换', async () => {
    let resolve!: (value: AudioBuffer) => void; decode.mockImplementation(() => new Promise<AudioBuffer>(yes => { resolve = yes; }));
    const controller = new AbortController(), commit = vi.fn(), report = vi.fn();
    const pending = hydrateWorkspace(makeDraft(), context, { signal: controller.signal, onDecodeError: report }).then(commit);
    for (let i = 0; i < 5; i++) await Promise.resolve(); controller.abort(); resolve(buffer());
    await expect(pending).rejects.toThrow(); expect(commit).not.toHaveBeenCalled(); expect(report).not.toHaveBeenCalled();
    decode.mockResolvedValue(buffer()); let checks = 0;
    await expect(hydrateWorkspace(makeDraft(false), context, { assertCurrent() { if (++checks >= 3) throw new Error('identity changed'); }, onDecodeError: report }).then(commit)).rejects.toThrow('identity');
    expect(commit).not.toHaveBeenCalled(); expect(report).not.toHaveBeenCalled();
  });
});
