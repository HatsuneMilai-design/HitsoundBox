import { useCallback, useEffect, useRef, useState } from 'react';
import { ListMusic, ArrowRight } from 'lucide-react';
import { useStore } from '@/store';
import { fetchModQueueByUserApi, type ModQueueSummary } from '@/lib/modQueueApi';
import { createLatestRequest } from '@/lib/latestRequest';
import { useSiteEvents } from '@/lib/siteEvents';

interface ModQueueProfileCardProps {
  osuId: number;
  isOwnProfile?: boolean;
}

/** 个人主页 / 他人主页侧栏展示的 Mod Queue 快捷卡片。 */
export function ModQueueProfileCard({ osuId, isOwnProfile = false }: ModQueueProfileCardProps) {
  const openModQueue = useStore((s) => s.openModQueue);
  const [state, setState] = useState<{ osuId: number; queue: ModQueueSummary | null; loaded: boolean }>({
    osuId,
    queue: null,
    loaded: false,
  });

  const request = useRef(createLatestRequest());
  const load = useCallback(async () => {
    try {
      const result = await request.current.run(signal => fetchModQueueByUserApi(osuId, undefined, signal));
      if (result.current) setState({ osuId, queue: result.value.queue, loaded: true });
    } catch {
      setState(prev => prev.osuId === osuId && prev.loaded ? prev : { osuId, queue: null, loaded: true });
    }
  }, [osuId]);

  useEffect(() => {
    const current = request.current;
    void load();
    return () => current.cancel();
  }, [load]);

  useSiteEvents(['mod_queues'], load);

  const current = state.osuId === osuId ? state : null;
  if (!current?.loaded) return null;
  const q = current.queue;

  if (!q) {
    if (!isOwnProfile) return null;
    return (
      <section className="profile-panel" aria-label="我的 Mod Queue">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h2 className="profile-panel-title flex items-center gap-1.5 m-0">
            <ListMusic size={15} className="text-[#FF66AB]" />
            Mod Queue
          </h2>
          <span className="rounded-full border border-[var(--hsb-border-subtle)] bg-[var(--hsb-fill-2)] px-2 py-0.5 text-[11px] text-[var(--hsb-ink-3)]">未开通</span>
        </div>
        <button
          type="button"
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#FF66AB] px-3 py-2 text-xs font-semibold text-[#24141e] hover:bg-[#ff8cbe] active:scale-[0.98] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer"
          onClick={() => openModQueue(null)}
        >
          前往开通 Mod Queue <ArrowRight size={14} />
        </button>
      </section>
    );
  }

  return (
    <section className="profile-panel" aria-label="Mod Queue">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <h2 className="profile-panel-title flex items-center gap-1.5 m-0 truncate" title={q.name}>
          <ListMusic size={15} className="text-[#FF66AB] shrink-0" />
          <span className="truncate">{q.name}</span>
        </h2>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
            q.isOpen ? 'border-[rgb(16_185_129/30%)] bg-[rgb(16_185_129/12%)] text-[#6ee7b7]' : 'border-[var(--hsb-border-subtle)] bg-[var(--hsb-fill-2)] text-[var(--hsb-ink-3)]'
          }`}
        >
          {q.isOpen ? '开启中' : '已关闭'}
        </span>
      </div>
      {q.description ? (
        <p className="text-xs text-zinc-400 leading-relaxed line-clamp-2 mb-2.5">{q.description}</p>
      ) : (
        <p className="text-xs text-zinc-500 italic mb-2.5">暂无队列简介</p>
      )}
      <div className="flex items-center justify-between text-[11px] text-[var(--hsb-ink-3)] tabular-nums mb-3">
        <span>待阅 {q.pendingCount} / {q.maxPending}</span>
        <span>已阅 {q.readCount}</span>
      </div>
      <button
        type="button"
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-[10px] border border-[var(--hsb-border-subtle)] bg-[var(--hsb-fill-2)] px-3 py-2 text-xs font-medium text-[var(--hsb-ink-1)] shadow-[var(--hsb-rim-top)] hover:border-[var(--hsb-border-hover-apple)] hover:bg-[var(--hsb-fill-3)] hover:text-[var(--hsb-accent-text)] active:scale-[0.98] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer"
        onClick={() => openModQueue(q.owner.osuId)}
      >
        {isOwnProfile ? '管理我的队列' : q.isOpen ? '进入队列 / 投稿' : '查看队列'}
        <ArrowRight size={14} />
      </button>
    </section>
  );
}
