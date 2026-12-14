import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PATCH } from '@/workshop/model';
import { flushUntilClean, loadDraft, loadWorkspaceDraft, parseWorkspaceDraft, saveWorkspaceDraft, WorkspaceDraftWriter, type WorkspaceDraft } from '@/workshop/storage';

const db = vi.hoisted(() => ({ current: undefined as unknown, get: vi.fn(), put: vi.fn(), close: vi.fn() }));
vi.mock('idb', () => ({ openDB: vi.fn(async () => db) }));
const draft = (name = '组合'): WorkspaceDraft => ({ version: 2, name, activeId: 'b', tracks: [{ id: 'a', patch: DEFAULT_PATCH, sample: null, note: 72, included: false }, { id: 'b', patch: { ...DEFAULT_PATCH, gain: .4 }, sample: { name: 'b.wav', blob: new Blob(['wav']), origin: { kind: 'drum', packId: 'black-pearl', file: 'kick.wav' } }, note: 60, included: true }] });
const deferred = () => { let resolve!: () => void, reject!: (error: Error) => void; const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => { vi.clearAllMocks(); db.current = undefined; db.get.mockImplementation(async () => db.current); db.put.mockImplementation(async (_store, value) => { db.current = value; }); });
afterEach(() => { vi.useRealTimers(); });

describe('组合本机草稿迁移与原子校验', () => {
  it('旧单音效迁移后保持参数、原始Blob与来源，不在读取时写入或删旧记录', async () => {
    const old = { patch: { ...DEFAULT_PATCH, note: 64 }, sample: draft().tracks[1].sample };
    db.current = old;
    const loaded = await loadWorkspaceDraft();
    expect(loaded?.tracks).toHaveLength(1); expect(loaded?.tracks[0]).toMatchObject({ patch: old.patch, sample: old.sample, note: 64, included: true });
    expect(loaded?.tracks[0].sample?.blob).toBe(old.sample?.blob); expect(loaded?.activeId).toBe(loaded?.tracks[0].id);
    expect(db.put).not.toHaveBeenCalled(); expect(db.current).toBe(old); expect(db.close).toHaveBeenCalledOnce();
  });
  it('多组合重新读取保持顺序、音量、音高、参与状态与所选组，旧读接口仍返回所选组', async () => {
    const saved = draft(); await saveWorkspaceDraft(saved);
    expect(db.put).toHaveBeenCalledWith('draft', expect.objectContaining({ version: 2, activeId: 'b' }), 'current');
    expect(await loadWorkspaceDraft()).toEqual(saved);
    expect(await loadDraft()).toEqual({ patch: saved.tracks[1].patch, sample: saved.tracks[1].sample });
    db.current = undefined; expect(await loadWorkspaceDraft()).toBeNull();
  });
  it('坏的一组、重复ID、缺失所选组或未知版本整份报错，不写回部分成功内容', async () => {
    const original = draft(); db.current = original;
    const invalids: unknown[] = [
      { ...original, version: 3 }, { ...original, tracks: [] }, { ...original, activeId: 'gone' },
      { ...original, tracks: [original.tracks[0], original.tracks[0]] },
      { ...original, tracks: [original.tracks[0], { ...original.tracks[1], note: 128 }] },
      { ...original, tracks: [original.tracks[0], { ...original.tracks[1], patch: { ...DEFAULT_PATCH, gain: -1 } }] },
      { ...original, tracks: [original.tracks[0], { ...original.tracks[1], sample: { name: 'bad.wav', blob: 'invalid' } }] },
    ];
    for (const value of invalids) {
      expect(() => parseWorkspaceDraft(value)).toThrow();
      await expect(saveWorkspaceDraft(value as WorkspaceDraft)).rejects.toThrow();
      expect(db.current).toBe(original);
    }
    expect(db.put).not.toHaveBeenCalled();
    db.current = invalids[5]; await expect(loadWorkspaceDraft()).rejects.toThrow(); expect(db.close).toHaveBeenCalled();
  });
  it('缓存不接受超16组或合计超过128MiB，即使每个文件均低于20MiB', () => {
    const original = draft();
    expect(() => parseWorkspaceDraft({ ...original, tracks: Array.from({ length: 17 }, (_, i) => ({ ...original.tracks[0], id: String(i) })) })).toThrow();
    const blob = () => Object.defineProperty(new Blob(), 'size', { value: 20 * 1024 * 1024 });
    expect(() => parseWorkspaceDraft({ ...original, activeId: '0', tracks: Array.from({ length: 7 }, (_, i) => ({ ...original.tracks[0], id: String(i), sample: { name: 'large.wav', blob: blob() } })) })).toThrow('128');
  });
});

describe('组合草稿有序缓存', () => {
  it('旧失败不重新入队覆盖较新完整集合，写入按开始顺序串行', async () => {
    const first = deferred(), writes: WorkspaceDraft[] = [], report = vi.fn();
    const writer = new WorkspaceDraftWriter(async value => { writes.push(value); if (writes.length === 1) await first.promise; }, report);
    const old = draft('旧'), latest = draft('新');
    writer.schedule(old); const a = writer.flush(), failed = a.catch(() => {}); await tick();
    writer.schedule(latest); const b = writer.flush(); await tick(); expect(writes).toEqual([old]); expect(writer.dirty).toBe(true);
    first.reject(new Error('旧写入失败')); await failed; await b; await writer.flush();
    expect(writes).toEqual([old, latest]); expect(writer.dirty).toBe(false); expect(report).toHaveBeenLastCalledWith(null);
  });
  it('快速改多组只缓存最后集合，配额失败保留完整重试，不虚报保存', async () => {
    vi.useFakeTimers(); const write = vi.fn().mockRejectedValueOnce(new Error('quota')).mockResolvedValue(undefined), report = vi.fn();
    const writer = new WorkspaceDraftWriter(write, report), latest = draft('最新');
    writer.schedule(draft('旧')); writer.schedule(latest); await vi.advanceTimersByTimeAsync(400);
    expect(write).toHaveBeenCalledTimes(1); expect(write).toHaveBeenCalledWith(latest); expect(writer.dirty).toBe(true); expect(report).toHaveBeenLastCalledWith(expect.any(Error));
    await writer.flush(); expect(write).toHaveBeenCalledTimes(2); expect(write).toHaveBeenLastCalledWith(latest); expect(writer.dirty).toBe(false);
  });
  it('离开前循环 flush 到不再 dirty，flush 期间继续编辑的新快照也不会丢', async () => {
    const firstWrite = deferred(), writes: WorkspaceDraft[] = [];
    const writer = new WorkspaceDraftWriter(async value => { writes.push(value); if (writes.length === 1) await firstWrite.promise; });
    const first = draft('第一'), latest = draft('第二');
    writer.schedule(first);
    const leaving = flushUntilClean(writer);
    await tick(); expect(writes).toEqual([first]); expect(writer.dirty).toBe(true);
    writer.schedule(latest);
    firstWrite.resolve(); await leaving;
    expect(writes).toEqual([first, latest]); expect(writer.dirty).toBe(false);
  });
  it('循环 flush 遇写入失败向上抛错并保持 dirty，调用方不能静默离开', async () => {
    const writer = new WorkspaceDraftWriter(async () => { throw new Error('quota'); });
    writer.schedule(draft());
    await expect(flushUntilClean(writer)).rejects.toThrow('quota');
    expect(writer.dirty).toBe(true);
  });
});
