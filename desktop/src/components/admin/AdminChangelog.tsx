import { Pagination } from '@/components/ui';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Pencil, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import {
  createAdminChangelogApi,
  deleteAdminChangelogApi,
  fetchAdminChangelogApi,
  restoreAdminChangelogApi,
  updateAdminChangelogApi,
  type AdminChangelogEntry,
  type AdminChangelogPayload,
} from '@/lib/api';
import { isAdminOnlyChangelogEntry } from '@/lib/changelog';
import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { AppSelect } from '@/components/ui/app-select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

const PAGE_SIZE = 25;

const KIND_LABELS: Record<AdminChangelogEntry['kind'], string> = {
  feature: '新功能',
  improvement: '体验改进',
  fix: '问题修复',
};

const KIND_BADGE: Record<AdminChangelogEntry['kind'], string> = {
  feature: 'bg-emerald-500/15 text-emerald-300',
  improvement: 'bg-sky-500/15 text-sky-300',
  fix: 'bg-amber-500/15 text-amber-300',
};

const SOURCE_LABELS: Record<AdminChangelogEntry['source'], string> = {
  builtin: '内置',
  edited: '已修改',
  custom: '自定义',
};

const SOURCE_BADGE: Record<AdminChangelogEntry['source'], string> = {
  builtin: 'bg-[#28243c] text-zinc-400',
  edited: 'bg-[#FF66AB]/15 text-[#ffb4d5]',
  custom: 'bg-violet-500/20 text-violet-300',
};

interface FormState {
  id: string;
  title: string;
  kind: 'feature' | 'improvement' | 'fix';
  areasText: string;
  itemsText: string;
  noDate: boolean;
  date: string;
  time: string;
  timeSource: 'release' | 'record' | 'unknown';
  visibility: 'public' | 'admin';
  notify: boolean;
}

function nowBeijing(): { date: string; time: string } {
  const now = new Date();
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);
  return { date, time };
}

function emptyForm(): FormState {
  const { date, time } = nowBeijing();
  return {
    id: '',
    title: '',
    kind: 'feature',
    areasText: '首页',
    itemsText: '',
    noDate: false,
    date,
    time,
    timeSource: 'record',
    visibility: 'public',
    notify: false,
  };
}

function formFromEntry(entry: AdminChangelogEntry): FormState {
  return {
    id: entry.id,
    title: entry.title,
    kind: entry.kind,
    areasText: entry.areas.join(', '),
    itemsText: entry.items.join('\n'),
    noDate: entry.date === null,
    date: entry.date ?? nowBeijing().date,
    time: entry.time ?? '00:00:00',
    timeSource: entry.timeSource,
    visibility: isAdminOnlyChangelogEntry(entry) ? 'admin' : 'public',
    notify: false,
  };
}

export function AdminChangelog() {
  const adaptDevice = useDeviceAdaptation();
  const [entries, setEntries] = useState<AdminChangelogEntry[] | null>(null);
  const [deletedBuiltins, setDeletedBuiltins] = useState<Omit<AdminChangelogEntry, 'source' | 'updatedAt'>[]>([]);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | AdminChangelogEntry['kind']>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | AdminChangelogEntry['source']>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'public' | 'admin'>('all');
  const [page, setPage] = useState(1);
  const [showDeleted, setShowDeleted] = useState(false);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<AdminChangelogEntry | null>(null);
  const [form, setForm] = useState<FormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    fetchAdminChangelogApi()
      .then((res) => {
        if (!alive) return;
        setError('');
        setEntries(res.entries);
        setDeletedBuiltins(res.deletedBuiltins);
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : '加载更新日志失败';
        if (alive) setError(msg);
        toast.error(msg);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const filtered = useMemo(() => {
    if (!entries) return [];
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      if (sourceFilter !== 'all' && entry.source !== sourceFilter) return false;
      const adminOnly = isAdminOnlyChangelogEntry(entry);
      if (visibilityFilter === 'admin' && !adminOnly) return false;
      if (visibilityFilter === 'public' && adminOnly) return false;
      if (!q) return true;
      return [entry.id, entry.title, ...entry.items, ...entry.areas, entry.date ?? '项目初期']
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [entries, query, kindFilter, sourceFilter, visibilityFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const shown = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const openCreate = () => {
    setEditingEntry(null);
    setForm(emptyForm());
    setDialogOpen(true);
  };

  const openEdit = (entry: AdminChangelogEntry) => {
    setEditingEntry(entry);
    setForm(formFromEntry(entry));
    setDialogOpen(true);
  };

  const handleSave = async () => {
    const title = form.title.trim();
    const items = form.itemsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const areas = [
      ...new Set(
        form.areasText
          .split(/[,，、/]/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];

    if (title.length < 2) {
      toast.error('标题至少需要 2 个字符');
      return;
    }
    if (items.length === 0) {
      toast.error('请至少填写 1 条更新内容（每行一条）');
      return;
    }
    if (areas.length === 0) {
      toast.error('请至少填写 1 个模块标签');
      return;
    }

    const payload: AdminChangelogPayload = {
      title,
      kind: form.kind,
      areas,
      items,
      date: form.noDate ? null : form.date.trim() || nowBeijing().date,
      time: form.noDate ? null : form.time.trim() || '00:00:00',
      timeSource: form.noDate ? 'unknown' : form.timeSource,
      visibility: form.visibility,
    };

    setSaving(true);
    try {
      if (editingEntry) {
        await updateAdminChangelogApi(editingEntry.id, payload);
        toast.success('已更新该条更新日志');
      } else {
        if (form.id.trim()) payload.id = form.id.trim();
        payload.notify = form.notify;
        await createAdminChangelogApi(payload);
        toast.success(
          form.notify
            ? form.visibility === 'admin'
              ? '已新增管理员更新日志并推送管理员通知'
              : '已新增更新日志并推送全员通知'
            : '已新增更新日志',
        );
      }
      setDialogOpen(false);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (entry: AdminChangelogEntry) => {
    const msg =
      entry.source === 'custom'
        ? `确认永久删除自定义更新日志「${entry.title}」？`
        : `确认删除内置更新日志「${entry.title}」？（可在「已删除内置」中恢复）`;
    if (!await confirmDialog(msg)) return;
    setBusyId(entry.id);
    try {
      await deleteAdminChangelogApi(entry.id);
      toast.success('已删除更新日志');
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleRestore = async (id: string) => {
    setBusyId(id);
    try {
      await restoreAdminChangelogApi(id);
      toast.success('已恢复内置更新日志默认内容');
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复失败');
    } finally {
      setBusyId(null);
    }
  };

  if (error && !entries) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-xs text-zinc-400">
        <p>{error}</p>
        <Button size="sm" variant="outline" onClick={reload}>
          重试
        </Button>
      </div>
    );
  }

  if (!entries) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="admin-changelog">
      {/* Toolbar */}
      <div className={adaptDevice ? 'flex flex-wrap items-center gap-2' : 'flex items-center gap-2'}>
        <div className={adaptDevice ? 'relative min-w-0 flex-1 basis-48' : 'relative flex-1'}>
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="搜索标题、内容、模块或 ID…"
            className="h-8 border-[#28243c] bg-[#0e0d18] pl-8 text-xs"
          />
        </div>
        <AppSelect
          value={kindFilter}
          onChange={(e) => {
            setKindFilter(e.target.value as typeof kindFilter);
            setPage(1);
          }}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="all">全部类型</option>
          <option value="feature">新功能</option>
          <option value="improvement">体验改进</option>
          <option value="fix">问题修复</option>
        </AppSelect>
        <AppSelect
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value as typeof sourceFilter);
            setPage(1);
          }}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="all">全部来源</option>
          <option value="builtin">内置</option>
          <option value="edited">已修改</option>
          <option value="custom">自定义</option>
        </AppSelect>
        <AppSelect
          value={visibilityFilter}
          onChange={(e) => {
            setVisibilityFilter(e.target.value as typeof visibilityFilter);
            setPage(1);
          }}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="all">全部可见性</option>
          <option value="public">公开</option>
          <option value="admin">仅管理员可见</option>
        </AppSelect>
        {deletedBuiltins.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 border-[#28243c] bg-[#12111f] text-xs text-zinc-300 hover:bg-[#1e1b30]"
            onClick={() => setShowDeleted((v) => !v)}
          >
            已删除内置 ({deletedBuiltins.length})
          </Button>
        )}
        <Button
          size="sm"
          className="h-8 bg-[#FF66AB] text-xs font-semibold text-[#1a0a14] hover:bg-[#ff7fb6]"
          onClick={openCreate}
          data-testid="admin-changelog-add"
        >
          <Plus className="mr-1 h-3.5 w-3.5" />
          新增更新日志
        </Button>
      </div>

      {/* Deleted Built-ins Drawer */}
      {showDeleted && deletedBuiltins.length > 0 && (
        <div className="rounded-lg border border-[#28243c] bg-[#12111f] p-3">
          <div className="mb-2 flex items-center justify-between text-xs font-semibold text-zinc-300">
            <span>已删除的内置更新日志（可一键恢复）</span>
            <button
              type="button"
              className="text-[11px] text-zinc-500 hover:text-zinc-300"
              onClick={() => setShowDeleted(false)}
            >
              收起
            </button>
          </div>
          <div className="space-y-1.5">
            {deletedBuiltins.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded border border-[#28243c]/70 bg-[#0e0d18] px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="mr-2 font-mono text-[10px] text-zinc-500">{item.date ?? '初期'}</span>
                  <span className="truncate text-zinc-300">{item.title}</span>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 shrink-0 text-[11px] text-[#ffb4d5] hover:bg-[#FF66AB]/15"
                  disabled={busyId === item.id}
                  onClick={() => void handleRestore(item.id)}
                >
                  <RotateCcw className="mr-1 h-3 w-3" />
                  恢复
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Entries List */}
      <div className="space-y-2">
        {shown.map((entry) => (
          <article
            key={entry.id}
            className="rounded-lg border border-[#28243c] bg-[#12111f] p-3 transition-colors hover:border-[#393458]"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-mono tabular-nums text-zinc-400">
                    {entry.date ? `${entry.date}${entry.time ? ` ${entry.time}` : ''}` : '项目建立初期'}
                  </span>
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${KIND_BADGE[entry.kind]}`}>
                    {KIND_LABELS[entry.kind]}
                  </span>
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${SOURCE_BADGE[entry.source]}`}>
                    {SOURCE_LABELS[entry.source]}
                  </span>
                  {isAdminOnlyChangelogEntry(entry) && (
                    <span className="rounded-full border border-amber-400/30 bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                      仅管理员可见
                    </span>
                  )}
                  {entry.areas.map((area) => (
                    <span
                      key={area}
                      className="rounded bg-[#1b192d] px-1.5 py-0.5 text-[10px] text-zinc-400"
                    >
                      {area}
                    </span>
                  ))}
                  <span className="font-mono text-[10px] text-zinc-600">{entry.id}</span>
                </div>
                <h3 className="text-sm font-semibold text-zinc-100">{entry.title}</h3>
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-zinc-400">
                  {entry.items.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-zinc-300 hover:bg-[#28243c] hover:text-white"
                  onClick={() => openEdit(entry)}
                >
                  <Pencil className="mr-1 h-3 w-3" />
                  编辑
                </Button>
                {entry.source === 'edited' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-[#ffb4d5] hover:bg-[#FF66AB]/15"
                    disabled={busyId === entry.id}
                    onClick={() => void handleRestore(entry.id)}
                  >
                    <RotateCcw className="mr-1 h-3 w-3" />
                    恢复默认
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-red-400 hover:bg-red-500/15 hover:text-red-300"
                  disabled={busyId === entry.id}
                  onClick={() => void handleDelete(entry)}
                >
                  <Trash2 className="mr-1 h-3 w-3" />
                  删除
                </Button>
              </div>
            </div>
          </article>
        ))}

        {shown.length === 0 && (
          <div className="rounded-lg border border-[#28243c] bg-[#12111f] py-12 text-center text-xs text-zinc-500">
            没有匹配的更新日志条目
          </div>
        )}
      </div>

      {/* Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span className="tabular-nums">
          共 {filtered.length} 条记录 · 第 {currentPage}/{totalPages} 页
        </span>
        <Pagination page={currentPage} totalPages={totalPages} onPageChange={setPage} />
      </div>

      {/* Create / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={(o) => !saving && setDialogOpen(o)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto border-[#28243c] bg-[#12111f] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-sm">
              {editingEntry ? '编辑更新日志' : '新增更新日志'}
            </DialogTitle>
            <DialogDescription className="text-xs text-zinc-400">
              {form.visibility === 'admin'
                ? '仅管理员可见的条目不会对外公布，也不会推送给普通用户。'
                : '保存后将立即生效并同步展示在全站「更新日志」页面中。'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">标题 *</label>
              <Input
                value={form.title}
                maxLength={200}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="例如：优化编辑器时间轴交互"
                className="border-[#28243c] bg-[#0e0d18] text-xs"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">类型 *</label>
                <AppSelect
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value as FormState['kind'] })}
                  className="h-9 w-full rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-200"
                >
                  <option value="feature">新功能</option>
                  <option value="improvement">体验改进</option>
                  <option value="fix">问题修复</option>
                </AppSelect>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">模块标签（逗号分隔）*</label>
                <Input
                  value={form.areasText}
                  onChange={(e) => setForm({ ...form, areasText: e.target.value })}
                  placeholder="编辑器, 音效库, 桌面端"
                  className="border-[#28243c] bg-[#0e0d18] text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">日期 (YYYY-MM-DD)</label>
                <Input
                  value={form.date}
                  disabled={form.noDate}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                  placeholder="2026-11-28"
                  className="border-[#28243c] bg-[#0e0d18] text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">时间 (HH:MM:SS)</label>
                <Input
                  value={form.time}
                  disabled={form.noDate}
                  onChange={(e) => setForm({ ...form, time: e.target.value })}
                  placeholder="12:00:00"
                  className="border-[#28243c] bg-[#0e0d18] text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">时间口径</label>
                <AppSelect
                  value={form.noDate ? 'unknown' : form.timeSource}
                  disabled={form.noDate}
                  onChange={(e) =>
                    setForm({ ...form, timeSource: e.target.value as FormState['timeSource'] })
                  }
                  className="h-9 w-full rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-200"
                >
                  <option value="record">记录时间</option>
                  <option value="release">上线时刻</option>
                  <option value="unknown">未知</option>
                </AppSelect>
              </div>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-zinc-400">
              <input
                type="checkbox"
                checked={form.noDate}
                onChange={(e) => setForm({ ...form, noDate: e.target.checked })}
                className="accent-[#FF66AB]"
              />
              <span>归类为「项目建立初期」（无具体日期）</span>
            </label>

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">更新详情（每行一条）*</label>
              <Textarea
                rows={5}
                value={form.itemsText}
                onChange={(e) => setForm({ ...form, itemsText: e.target.value })}
                placeholder={'第一条改动说明\n第二条改动说明'}
                className="border-[#28243c] bg-[#0e0d18] text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">
                条目 ID {editingEntry ? '（不可修改）' : '（可选，留空自动生成）'}
              </label>
              <Input
                value={form.id}
                disabled={Boolean(editingEntry)}
                onChange={(e) => setForm({ ...form, id: e.target.value })}
                placeholder="例如：my-feature-update"
                className="border-[#28243c] bg-[#0e0d18] font-mono text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">可见范围 *</label>
              <AppSelect
                value={form.visibility}
                onChange={(e) => setForm({ ...form, visibility: e.target.value as FormState['visibility'] })}
                className="h-9 w-full rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-200"
              >
                <option value="public">公开（所有用户可见）</option>
                <option value="admin">仅管理员可见（不对外公布）</option>
              </AppSelect>
            </div>

            {!editingEntry && (
              <label className="flex items-center gap-2 text-[11px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.notify}
                  onChange={(e) => setForm({ ...form, notify: e.target.checked })}
                  className="accent-[#FF66AB]"
                />
                <span>
                  {form.visibility === 'admin'
                    ? '同时向管理员推送更新通知（普通用户不可见）'
                    : '同时向全体用户推送更新通知'}
                </span>
              </label>
            )}
          </div>

          <DialogFooter>
            <Button variant="ghost" disabled={saving} onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button
              className="bg-[#FF66AB] text-[#1a0a14] hover:bg-[#ff7fb6]"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
