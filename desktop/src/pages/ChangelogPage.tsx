import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, CalendarDays, ChevronRight, Clock3, Search, X } from 'lucide-react';
import TopBar from '@/components/TopBar';
import { CHANGELOG } from '@/data/changelog';
import { fetchChangelogApi } from '@/lib/api';
import {
  CHANGELOG_KINDS,
  changelogTimeLabel,
  changelogWeekday,
  filterChangelog,
  filterVisibleChangelogEntries,
  formatChangelogDate,
  groupChangelog,
  isAdminOnlyChangelogEntry,
  mergeChangelogEntries,
  monthOptions,
  type ChangelogDay,
  type ChangelogEntry,
  type ChangelogKind,
} from '@/lib/changelog';
import { usePageReady } from '@/lib/pageTransition';
import { useActivePageRefresh } from '@/lib/siteEvents';
import { useStore } from '@/store';
import './ChangelogPage.css';
import { AppSelect } from '@/components/ui/app-select';

const PAGE_SIZE = 20;
const TARGET_HIGHLIGHT_MS = 3600;
const UNFILTERED_KEY = JSON.stringify(['', 'all', 'all']);
const labelOf = (kind: ChangelogKind) => CHANGELOG_KINDS.find(option => option.value === kind)!.label;

function Entry({ entry, latest, target }: { entry: ChangelogEntry; latest: boolean; target: boolean }) {
  return <article
    id={`changelog-entry-${entry.id}`}
    className={`changelog-entry${latest ? ' is-latest' : ''}${target ? ' is-target' : ''}`}
    data-testid="changelog-entry"
    data-entry-id={entry.id}
    data-target={target ? 'true' : undefined}
  >
    <div className="changelog-entry-meta">
      <span className="changelog-time"><Clock3 size={15} aria-hidden="true" />
        {entry.date && entry.time ? <time dateTime={`${entry.date}T${entry.time}+08:00`}>{changelogTimeLabel(entry)}</time> : <span>时间未记录</span>}
      </span>
      <span className={`changelog-kind changelog-kind--${entry.kind}`}>{labelOf(entry.kind)}</span>
      {isAdminOnlyChangelogEntry(entry) && <span className="changelog-admin-only">仅管理员可见</span>}
      {entry.areas.map(area => <span key={area} className="changelog-area">{area}</span>)}
    </div>
    <h3>{entry.title}</h3>
    <ul>{entry.items.map(item => <li key={item}>{item}</li>)}</ul>
  </article>;
}
function Day({ day, first, firstEntry, highlightedId }: { day: ChangelogDay; first: boolean; firstEntry: string; highlightedId: string | null }) {
  return <section className={`changelog-day${first ? ' is-first' : ''}`} id={`changelog-day-${day.id}`} data-changelog-day={day.id} aria-labelledby={`changelog-title-${day.id}`}>
    <div className="changelog-day-rail" aria-hidden="true">
      <span className={`changelog-day-number${day.date ? '' : ' is-early'}`}>{day.date ? day.date.slice(-2) : '初期'}</span>
      <span className="changelog-month-label">{day.date ? `${day.date.slice(0, 4)}年${Number(day.date.slice(5, 7))}月` : '项目建立初期'}</span>
      <span className="changelog-weekday">{day.date ? changelogWeekday(day.date) : '日期未记录'}</span>
    </div>
    <h2 className="changelog-day-title" id={`changelog-title-${day.id}`}>{formatChangelogDate(day.date)}<CalendarDays size={16} aria-hidden="true" /></h2>
    <div className="changelog-day-card">
      {day.date === null && <p className="changelog-early-note">首批留存资料已有以下功能，具体完成日期和时刻没有保留。</p>}
      {day.entries.map(entry => <Entry key={entry.id} entry={entry} latest={entry.id === firstEntry} target={entry.id === highlightedId} />)}
    </div>
  </section>;
}

export default function ChangelogPage() {
  const view = useStore((s) => s.view);
  const user = useStore((s) => s.user);
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  const changelogTargetId = useStore((s) => s.changelogTargetId);
  const changelogNavigationRevision = useStore((s) => s.changelogNavigationRevision);

  const [rawEntries, setRawEntries] = useState<readonly ChangelogEntry[]>(CHANGELOG);
  const allEntries = useMemo(() => filterVisibleChangelogEntries(rawEntries, isAdmin), [rawEntries, isAdmin]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ChangelogKind | 'all'>('all');
  const [month, setMonth] = useState('all');
  const filterKey = JSON.stringify([query, kind, month]);
  const [paging, setPaging] = useState({ key: filterKey, count: PAGE_SIZE });
  const [activeDay, setActiveDay] = useState('');
  const [monthToggles, setMonthToggles] = useState<Record<string, boolean>>({});
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [handledJumpKey, setHandledJumpKey] = useState<string | null>(null);
  const [entryScrollRequest, setEntryScrollRequest] = useState<{ key: string; id: string } | null>(null);

  const main = useRef<HTMLElement>(null);
  const pendingDay = useRef<string | null>(null);
  const scrolledEntryKey = useRef<string | null>(null);
  const syncedRemote = useRef(false);
  const syncedAdminRef = useRef<boolean | null>(null);
  const fetchedTargets = useRef(new Set<string>());

  // 点击更新日志通知或深链访问时：在渲染阶段同步清除筛选、扩充分页并安排精确滚动与高亮。
  const currentJumpKey = view === 'changelog' && changelogTargetId ? `${changelogNavigationRevision}:${changelogTargetId}` : null;
  if (currentJumpKey && handledJumpKey !== currentJumpKey) {
    const index = allEntries.findIndex(e => e.id === changelogTargetId);
    if (index >= 0) {
      const targetEntry = allEntries[index];
      const needed = index + 1;
      setHandledJumpKey(currentJumpKey);
      setQuery('');
      setKind('all');
      setMonth('all');
      setActiveDay(targetEntry.date ?? 'early');
      setPaging((prev) => ({
        key: UNFILTERED_KEY,
        count: prev.key === UNFILTERED_KEY ? Math.max(prev.count, needed) : Math.max(PAGE_SIZE, needed),
      }));
      setHighlightedId(targetEntry.id);
      setEntryScrollRequest({ key: currentJumpKey, id: targetEntry.id });
    }
  }

  const months = useMemo(() => monthOptions(allEntries), [allEntries]);
  const entries = useMemo(() => filterChangelog(allEntries, { query, kind, month }), [allEntries, query, kind, month]);
  const days = useMemo(() => groupChangelog(entries), [entries]);
  const { monthGroups, earlyDay, defaultOpenMonths } = useMemo(() => {
    const groups: { key: string; label: string; days: ChangelogDay[]; entryCount: number }[] = [];
    const byKey = new Map<string, (typeof groups)[number]>();
    let early: ChangelogDay | null = null;
    for (const day of days) {
      if (!day.date) {
        early = day;
        continue;
      }
      const key = day.date.slice(0, 7);
      let group = byKey.get(key);
      if (!group) {
        group = {
          key,
          label: `${Number(day.date.slice(0, 4))}年${Number(day.date.slice(5, 7))}月`,
          days: [],
          entryCount: 0,
        };
        byKey.set(key, group);
        groups.push(group);
      }
      group.days.push(day);
      group.entryCount += day.entries.length;
    }
    const defaults = new Set<string>();
    if (groups[0]) defaults.add(groups[0].key);
    if (groups[1] && groups[0].days.length + groups[1].days.length <= 12) {
      defaults.add(groups[1].key);
    }
    return { monthGroups: groups, earlyDay: early, defaultOpenMonths: defaults };
  }, [days]);
  const limit = paging.key === filterKey ? paging.count : PAGE_SIZE;
  const shownDays = useMemo(() => groupChangelog(entries.slice(0, limit)), [entries, limit]);
  const currentDay = days.some(day => day.id === activeDay) ? activeDay : days[0]?.id;
  const filtered = !!query.trim() || kind !== 'all' || month !== 'all';
  const hasMore = limit < entries.length;
  usePageReady(true);

  // 拉取网站最新更新日志并与本地静态备份合并（客户端未重装安装包或浏览器旧缓存时也能展示并定位最新更新项）。
  useEffect(() => {
    if (view !== 'changelog') {
      syncedRemote.current = false;
      syncedAdminRef.current = null;
      return;
    }
    if (syncedAdminRef.current !== isAdmin) {
      syncedRemote.current = false;
      fetchedTargets.current.clear();
    }
    const missingTarget = Boolean(changelogTargetId && !allEntries.some(e => e.id === changelogTargetId));
    if (missingTarget && changelogTargetId) {
      if (fetchedTargets.current.has(changelogTargetId)) return;
    } else if (syncedRemote.current) {
      return;
    }
    let cancelled = false;
    void fetchChangelogApi({ entryId: missingTarget ? changelogTargetId : null, force: true })
      .then((res) => {
        if (cancelled) return;
        syncedRemote.current = true;
        syncedAdminRef.current = isAdmin;
        if (missingTarget && changelogTargetId) fetchedTargets.current.add(changelogTargetId);
        if (!Array.isArray(res?.changelog) || res.changelog.length === 0) return;
        setRawEntries(mergeChangelogEntries(res.changelog, CHANGELOG, res.deletedIds));
      })
      .catch(() => { /* keep bundled changelog; allow retry next visit */ });
    return () => { cancelled = true; };
  }, [view, changelogTargetId, allEntries, isAdmin]);

  useActivePageRefresh({
    active: view === 'changelog',
    backgroundRefresh: true,
    scopes: ['changelog'],
    onRefresh: async () => {
      try {
        const res = await fetchChangelogApi({ force: true });
        if (Array.isArray(res?.changelog) && res.changelog.length > 0) {
          setRawEntries(mergeChangelogEntries(res.changelog, CHANGELOG, res.deletedIds));
        }
      } catch {
        /* keep current changelog */
      }
    },
  });

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => {
      setHighlightedId((current) => (current === highlightedId ? null : current));
    }, TARGET_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightedId, changelogNavigationRevision]);

  useLayoutEffect(() => {
    if (view !== 'changelog') return;
    const host = main.current;
    if (!host || host.getClientRects().length === 0) return;
    const behavior: ScrollBehavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (entryScrollRequest && scrolledEntryKey.current !== entryScrollRequest.key) {
      const target = document.getElementById(`changelog-entry-${entryScrollRequest.id}`);
      if (!target) return;
      scrolledEntryKey.current = entryScrollRequest.key;
      pendingDay.current = null;
      target.scrollIntoView({ block: 'start', behavior });
      return;
    }
    const id = pendingDay.current;
    if (!id) return;
    const target = document.getElementById(`changelog-day-${id}`);
    if (!target) return;
    pendingDay.current = null;
    target.scrollIntoView({ block: 'start', behavior });
  }); // 点击已经显示的同一天或同一更新项也要定位；只在有pending目标且页面可见时执行DOM滚动。
  const resetScroll = () => { pendingDay.current = null; main.current?.scrollTo({ top: 0 }); };
  const clear = () => { setQuery(''); setKind('all'); setMonth('all'); resetScroll(); };
  const jump = (day: ChangelogDay) => {
    const last = day.entries.at(-1)!;
    const needed = entries.findIndex(entry => entry.id === last.id) + 1;
    pendingDay.current = day.id;
    setActiveDay(day.id);
    if (day.date) {
      const mKey = day.date.slice(0, 7);
      setMonthToggles((prev) => (prev[mKey] === true ? prev : { ...prev, [mKey]: true }));
    }
    setPaging({ key: filterKey, count: Math.max(limit, needed) });
  };
  const onScroll = () => {
    const host = main.current;
    if (!host) return;
    const top = host.getBoundingClientRect().top + 32;
    let id = shownDays[0]?.id ?? '';
    for (const group of host.querySelectorAll<HTMLElement>('[data-changelog-day]')) {
      if (group.getBoundingClientRect().top <= top) id = group.dataset.changelogDay!;
    }
    setActiveDay(previous => previous === id ? previous : id);
  };
  const monthSelect = (id: string) => <div className="changelog-month-control">
    <label className="changelog-sr-only" htmlFor={id}>选择月份</label>
    <AppSelect id={id} value={month} onChange={event => { setMonth(event.target.value); resetScroll(); }} data-testid={id}>
      {months.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </AppSelect>
  </div>;

  return <div className="changelog-page" data-testid="changelog-page">
    <TopBar />
    <main className="changelog-scroll" ref={main} onScroll={onScroll}>
      <div className="changelog-content">
        <header className="changelog-heading">
          <div className="changelog-intro">
            <span className="hsb-card-eyebrow changelog-eyebrow">RELEASE NOTES</span>
            <h1>更新日志</h1>
          </div>
          <div className="changelog-find">
            <div className="changelog-search"><Search size={18} aria-hidden="true" />
              <label htmlFor="changelog-search" className="changelog-sr-only">搜索更新</label>
              <input id="changelog-search" type="search" value={query} placeholder="搜索功能或改动" autoComplete="off" onChange={event => { setQuery(event.target.value); resetScroll(); }} />
              {query && <button aria-label="清除关键词" onClick={() => { setQuery(''); resetScroll(); }}><X size={15} /></button>}
            </div>
          </div>
        </header>
        <div className="changelog-layout">
          <aside className="changelog-archive" aria-label="历史日期导航">
            <div className="changelog-archive-head">
              <div className="changelog-archive-title-row">
                <span>浏览历史</span>
                <span className="changelog-archive-count">{days.length} 天</span>
              </div>
              {monthSelect('changelog-month-desktop')}
            </div>
            <div className="changelog-archive-body">
              <nav aria-label="跳转到更新日期">
                {monthGroups.map((group) => {
                  const hasActive = group.days.some((d) => d.id === currentDay);
                  const open = filtered || (group.key in monthToggles ? monthToggles[group.key] : defaultOpenMonths.has(group.key) || hasActive);
                  return (
                    <div key={group.key} className="changelog-month-group" data-open={open ? 'true' : 'false'}>
                      <button
                        type="button"
                        className="changelog-month-toggle"
                        aria-expanded={open}
                        onClick={() => setMonthToggles((prev) => ({ ...prev, [group.key]: !open }))}
                      >
                        <ChevronRight size={13} className="changelog-month-chevron" aria-hidden="true" />
                        <span className="changelog-month-name">{group.label}</span>
                        <span className="changelog-month-meta">{group.days.length} 天</span>
                      </button>
                      {open && (
                        <div className="changelog-month-list">
                          {group.days.map((day) => (
                            <button
                              type="button"
                              key={day.id}
                              className="changelog-date-item"
                              aria-current={currentDay === day.id ? 'date' : undefined}
                              onClick={() => jump(day)}
                              data-testid={`changelog-jump-${day.id}`}
                            >
                              <span className="changelog-date-label">{`${Number(day.date!.slice(5, 7))}月${Number(day.date!.slice(8, 10))}日`}</span>
                              <span className="changelog-date-badge">{day.entries.length}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {earlyDay && (
                  <div className="changelog-early-divider">
                    <button
                      type="button"
                      className="changelog-date-item changelog-date-early"
                      aria-current={currentDay === earlyDay.id ? 'date' : undefined}
                      onClick={() => jump(earlyDay)}
                      data-testid={`changelog-jump-${earlyDay.id}`}
                    >
                      <span className="changelog-date-label">项目初期</span>
                      <span className="changelog-date-badge">{earlyDay.entries.length}</span>
                    </button>
                  </div>
                )}
              </nav>
            </div>
          </aside>
          <div className="changelog-feed">
            <div className="changelog-mobile-month">{monthSelect('changelog-month-mobile')}<span>北京时间</span></div>
            <div className="changelog-filters" role="group" aria-label="更新类型">
              {CHANGELOG_KINDS.map(option => <button key={option.value} aria-pressed={kind === option.value} onClick={() => { setKind(option.value); resetScroll(); }}>{option.label}</button>)}
            </div>
            {filtered && <p className="changelog-results" role="status"><button onClick={clear}>清除筛选</button></p>}
            {entries.length ? <>
              <div className="changelog-days">{shownDays.map((day, index) => <Day key={day.id} day={day} first={index === 0} firstEntry={entries[0].id} highlightedId={highlightedId} />)}</div>
              <div className="changelog-continue">
                {hasMore ? <button className="changelog-load-more" onClick={() => setPaging({ key: filterKey, count: limit + PAGE_SIZE })} data-testid="changelog-load-more"><ArrowDown size={15} aria-hidden="true" />加载更早的更新</button>
                  : <p data-testid="changelog-end">{filtered ? '这些条件下的全部记录已经显示。' : '全部更新已显示，已经回到项目建立初期。'}</p>}
              </div>
            </> : <div className="changelog-empty" data-testid="changelog-empty"><Search size={44} aria-hidden="true" /><h2>没有找到相关更新</h2><p>换个词试试，或清除筛选查看全部更新。</p><button onClick={clear}>清除筛选</button></div>}
          </div>
        </div>
        <footer className="changelog-footer"><span>HitsoundBox</span><span>音效库与编辑器的更新记录</span></footer>
      </div>
    </main>
  </div>;
}
