import { useEffect, useRef, useState } from 'react';
import { Cloud, Download, FolderOpen, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useStore } from '@/store';
import { apiSessionVersion } from '@/lib/api';
import { loginUrlFor } from '@/lib/route';
import type { WorkspaceDraft } from './storage';
import { prepareWorkshopProject, saveWorkshopProject, listWorkshopProjects, openWorkshopProject, deleteWorkshopProject, buildWorkshopProjectFile, readWorkshopProjectFile, type PreparedProject, type ProjectRecord, type ProjectTask } from './projects';
import './WorkshopProjects.css';

const identity = () => { const state = useStore.getState(); return `${apiSessionVersion()}:${state.user?.id ?? 'guest'}:${state.user?.role ?? ''}:${state.user?.status ?? ''}:${state.view}`; };
const message = (error: unknown) => error instanceof Error ? error.message : '工程操作失败，请重试';
export function WorkshopProjects({ disabled = false, createSnapshot, onOpen, onBusyChange }: {
  disabled?: boolean;
  createSnapshot(): WorkspaceDraft | Promise<WorkspaceDraft>;
  onOpen(draft: WorkspaceDraft, task: Pick<ProjectTask, 'signal' | 'assertCurrent'>): Promise<void>;
  onBusyChange?(busy: boolean): void;
}) {
  const user = useStore(state => state.user), [open, setOpen] = useState(false), [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [projects, setProjects] = useState<ProjectRecord[]>([]), [candidate, setCandidate] = useState<{ id?: string; file?: File; name: string } | null>(null), [deleting, setDeleting] = useState<ProjectRecord | null>(null), [retry, setRetry] = useState(false);
  const controller = useRef<AbortController | null>(null), owner = useRef(''), mounted = useRef(true), busyRef = useRef(false), prepared = useRef<PreparedProject | null>(null), input = useRef<HTMLInputElement>(null), onBusy = useRef(onBusyChange);
  useEffect(() => { onBusy.current = onBusyChange; }, [onBusyChange]);
  const markBusy = (label: string) => { busyRef.current = !!label; setBusy(label); onBusy.current?.(!!label); };
  const current = (task: AbortController) => mounted.current && controller.current === task && !task.signal.aborted && owner.current === identity();
  const taskOptions = (task: AbortController): ProjectTask => ({ signal: task.signal, assertCurrent() { if (!current(task)) throw new Error('账号或页面已变化，原工程未被替换'); }, progress: value => { if (current(task)) markBusy(value); } });
  const start = () => { controller.current?.abort(); const task = new AbortController(); controller.current = task; owner.current = identity(); setError(''); setNotice(''); return task; };
  useEffect(() => {
    mounted.current = true;
    const stop = useStore.subscribe(() => { if (owner.current && owner.current !== identity()) { controller.current?.abort(); owner.current = ''; prepared.current = null; busyRef.current = false; setOpen(false); setBusy(''); setProjects([]); setCandidate(null); setDeleting(null); setRetry(false); onBusy.current?.(false); } });
    return () => { mounted.current = false; controller.current?.abort(); onBusy.current?.(false); stop(); };
  }, []);
  const refresh = async (task: AbortController) => { if (!useStore.getState().user) return; markBusy('正在读取工程列表…'); try { const rows = await listWorkshopProjects(taskOptions(task)); if (current(task)) setProjects(rows); } catch (failure) { if (current(task)) setError(message(failure)); } finally { if (current(task)) markBusy(''); } };
  const begin = () => { if (disabled || busyRef.current) return; const task = start(); prepared.current = null; setProjects([]); setCandidate(null); setDeleting(null); setRetry(false); setOpen(true); void refresh(task); };
  const save = async () => {
    if (busyRef.current || !useStore.getState().user) return; const task = start(); markBusy('正在准备完整工程…');
    try {
      const options = taskOptions(task);
      if (!prepared.current) { const snapshot = await createSnapshot(); options.assertCurrent(); const next = await prepareWorkshopProject(snapshot, { signal: task.signal }); options.assertCurrent(); prepared.current = next; }
      const saved = await saveWorkshopProject(prepared.current, options); options.assertCurrent(); prepared.current = null; setRetry(false); setNotice(`已保存私人新工程「${saved.name}」`); setProjects(rows => [saved, ...rows.filter(row => row.id !== saved.id)]);
    } catch (failure) { if (current(task)) { setError(message(failure)); setRetry(!!prepared.current); } }
    finally { if (current(task)) markBusy(''); }
  };
  const exportFile = async () => {
    if (busyRef.current) return; const task = start(); markBusy('正在打包工程原素材…');
    try { const snapshot = await createSnapshot(); const options = taskOptions(task); options.assertCurrent(); const result = await buildWorkshopProjectFile(snapshot, { signal: task.signal }); options.assertCurrent(); const url = URL.createObjectURL(result.blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = result.filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000); setNotice('完整工程文件已导出'); }
    catch (failure) { if (current(task)) setError(message(failure)); } finally { if (current(task)) markBusy(''); }
  };
  const load = async () => {
    if (!candidate || busyRef.current) return; const selected = candidate, task = start(); markBusy('正在读取完整工程…');
    try { const options = taskOptions(task), draft = selected.file ? await readWorkshopProjectFile(selected.file, { signal: task.signal }) : await openWorkshopProject(selected.id!, options); options.assertCurrent(); await onOpen(draft, options); options.assertCurrent(); setCandidate(null); setNotice(`已打开「${draft.name || '未命名组合'}」`); }
    catch (failure) { if (current(task)) setError(message(failure)); } finally { if (current(task)) markBusy(''); }
  };
  const remove = async () => {
    if (!deleting || busyRef.current) return; const selected = deleting, task = start(); markBusy('正在删除工程…');
    try { await deleteWorkshopProject(selected.id, taskOptions(task)); if (current(task)) { setProjects(rows => rows.filter(row => row.id !== selected.id)); setDeleting(null); setNotice('已删除云端工程，当前制作仍保留'); } }
    catch (failure) { if (current(task)) setError(message(failure)); } finally { if (current(task)) markBusy(''); }
  };
  const close = (next: boolean) => { if (busyRef.current) return; setOpen(next); if (!next) { controller.current?.abort(); owner.current = ''; prepared.current = null; setCandidate(null); setDeleting(null); } };
  return <>
    <button type="button" className="workshop-projects-trigger" data-testid="workshop-projects" disabled={disabled || !!busy} onClick={begin}><FolderOpen size={16} />工程</button>
    <Dialog open={open} onOpenChange={close}><DialogContent className="workshop-projects-dialog" showCloseButton={!busy}>
      <DialogHeader><DialogTitle>工坊工程</DialogTitle></DialogHeader>
      <div className="workshop-projects-actions"><button disabled={!!busy} onClick={() => void exportFile()}><Download size={15} />导出工程文件</button><button disabled={!!busy} onClick={() => input.current?.click()}><FolderOpen size={15} />导入工程文件</button>{user ? <button disabled={!!busy} onClick={() => void save()}><Cloud size={15} />{retry ? '重试保存该工程快照' : '保存新工程'}</button> : <a href={loginUrlFor('/workshop')}>登录后保存云工程</a>}</div>
      <input ref={input} className="workshop-hidden" type="file" accept=".zip,application/zip" aria-label="导入完整工坊工程" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) { setCandidate({ file, name: file.name }); setDeleting(null); setError(''); } }} />
      {retry && <p className="workshop-projects-note">重试会核对同一份固定快照，避免重复保存。若要保存新的修改，请关闭后重新打开工程窗口。</p>}
      {candidate && <div className="workshop-projects-confirm"><strong>打开「{candidate.name}」？</strong><p>打开后将替换当前组合。可先导出工程文件保留当前制作；读取失败时不会替换。</p><button disabled={!!busy} onClick={() => setCandidate(null)}>取消打开</button><button disabled={!!busy} onClick={() => void load()}>确认打开工程</button></div>}
      {deleting && <div className="workshop-projects-confirm"><p>删除云端「{deleting.name}」？当前正在编辑的组合会保留。</p><button disabled={!!busy} onClick={() => setDeleting(null)}>取消删除</button><button disabled={!!busy} onClick={() => void remove()}>确认删除工程</button></div>}
      {user && <section className="workshop-projects-list" aria-label="自己的云端工坊工程"><div><strong>我的云工程</strong><button disabled={!!busy} onClick={() => void refresh(start())}>刷新工程列表</button></div>{projects.length ? projects.map(project => <article className="workshop-project-card" key={project.id}><span><strong>{project.name}</strong><small>{new Date(project.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · {(project.size / 1024 / 1024).toFixed(2)} MiB</small></span><button aria-label={`打开工程 ${project.name}`} disabled={!!busy} onClick={() => { setCandidate({ id: project.id, name: project.name }); setDeleting(null); }}>打开</button><button aria-label={`删除工程 ${project.name}`} disabled={!!busy} onClick={() => { setDeleting(project); setCandidate(null); }}><Trash2 size={14} /></button></article>) : <p>尚无工程，保存时会创建一份独立快照。</p>}</section>}
      {busy && <p role="status">{busy}</p>}{error && <p className="workshop-projects-error" role="alert">{error}</p>}{notice && <p className="workshop-projects-success" role="status">{notice}</p>}
      <div className="workshop-projects-bottom">{busy && <button onClick={() => { controller.current?.abort(); markBusy(''); setError('操作已取消；已上传但尚未引用的素材会按现有规则回收。保存结果不确定时请刷新列表核对。'); }}>取消操作</button>}<button disabled={!!busy} onClick={() => close(false)}>完成</button></div>
    </DialogContent></Dialog>
  </>;
}
