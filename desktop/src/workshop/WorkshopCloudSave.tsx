import { useEffect, useRef, useState } from 'react';
import { CloudUpload, LoaderCircle, Lock, Check } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiSessionVersion, fetchLibraryDetail } from '@/lib/api';
import { getPublicSiteOrigin } from '@/lib/desktopBridge';
import { loginUrlFor } from '@/lib/route';
import { useStore } from '@/store';
import type { CommunityLibrary } from '@/types';
import { compatibleWorkshopLibrary, drumProvenance, saveWorkshopSnapshot, validateWorkshopFilename, validateWorkshopProvenance,
  WorkshopSaveUncertainError, type WorkshopProvenance, type WorkshopSnapshot } from './cloudSave';
import './WorkshopCloudSave.css';
import { AppSelect } from '@/components/ui/app-select';

type SourceChoice = '' | 'original' | 'derived';
const identity = () => {
  const user = useStore.getState().user;
  return user ? `${apiSessionVersion()}:${user.id}:${user.role}:${user.status}` : 'guest';
};
export function WorkshopCloudSave({ disabled = false, createSnapshot, className = '', onBusyChange, currentTrack = false }: {
  disabled?: boolean;
  createSnapshot(): Promise<WorkshopSnapshot>;
  className?: string;
  onBusyChange?(busy: boolean): void;
  currentTrack?: boolean;
}) {
  const user = useStore(state => state.user);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const [snapshot, setSnapshot] = useState<WorkshopSnapshot | null>(null), [filename, setFilename] = useState('');
  const [libraries, setLibraries] = useState<CommunityLibrary[]>([]), [listError, setListError] = useState('');
  const [loading, setLoading] = useState(false), [target, setTarget] = useState('new'), [name, setName] = useState('');
  const [sourceChoice, setSourceChoice] = useState<SourceChoice>(''), [creator, setCreator] = useState(''), [sourceUrl, setSourceUrl] = useState(''), [license, setLicense] = useState('');
  const [creatorId, setCreatorId] = useState<number | undefined>();
  const [success, setSuccess] = useState<{ name: string; pending: boolean } | null>(null), [uncertain, setUncertain] = useState(false);
  const controller = useRef<AbortController | null>(null), session = useRef(''), mounted = useRef(true), busyRef = useRef(false);
  const onBusy = useRef(onBusyChange); useEffect(() => { onBusy.current = onBusyChange; }, [onBusyChange]);
  const markBusy = (label: string) => { busyRef.current = !!label; setBusy(label); onBusy.current?.(!!label); };
  const isCurrent = (task: AbortController, owner: string) => mounted.current && controller.current === task && !task.signal.aborted && session.current === owner && owner === identity();
  const assertCurrent = (task: AbortController, owner: string) => {
    if (!isCurrent(task, owner)) throw new Error('账号已变化，请重新打开保存窗口');
  };
  useEffect(() => {
    mounted.current = true;
    const stop = useStore.subscribe(() => {
      if (session.current && session.current !== identity()) {
        controller.current?.abort(); session.current = '';
        setOpen(false); setSnapshot(null); setLibraries([]); setError(''); setBusy(''); busyRef.current = false; onBusy.current?.(false);
        toast.info('登录身份已变化，请重新选择音效库');
      }
    });
    return () => { mounted.current = false; controller.current?.abort(); session.current = ''; onBusy.current?.(false); stop(); };
  }, []);
  const refreshLibraries = async (task: AbortController, owner: string) => {
    setLoading(true); setListError('');
    try {
      const response = await fetch('/api/libraries/mine', { signal: task.signal, credentials: 'same-origin' });
      const data = await response.json(); assertCurrent(task, owner);
      if (!response.ok) throw new Error(data?.error ?? '自己的音效库加载失败');
      const ownerId = useStore.getState().user?.id;
      setLibraries((data.libraries as CommunityLibrary[]).filter(lib => lib.owner_id === ownerId && !lib.is_system));
    } catch (failure) { if (isCurrent(task, owner)) setListError(failure instanceof Error ? failure.message : '音效库加载失败'); }
    finally { if (isCurrent(task, owner)) setLoading(false); }
  };
  const begin = async () => {
    if (busyRef.current || disabled || !user) return;
    controller.current?.abort(); const task = new AbortController(), owner = identity(); controller.current = task; session.current = owner;
    setOpen(true); setSnapshot(null); setError(''); setUncertain(false); setSuccess(null); setLibraries([]); setTarget('new');
    setCreator(''); setCreatorId(undefined); setSourceUrl(''); setLicense(''); setSourceChoice('');
    markBusy('正在生成成品…');
    void refreshLibraries(task, owner);
    try {
      const captured = await createSnapshot(); assertCurrent(task, owner);
      setSnapshot(captured); setFilename(validateWorkshopFilename(captured.filename)); setName(captured.filename.replace(/\.wav$/i, '').slice(0, 60) || '我的工坊音效');
      const source = drumProvenance(captured.origin);
      if (source) { setSourceChoice('derived'); setCreator(source.originalCreator ?? ''); setSourceUrl(source.sourceUrl ?? ''); setLicense(source.licenseInfo ?? ''); }
      else if (captured.sourceKind === 'synth') setSourceChoice('original');
      else if (captured.origin?.kind === 'library') {
        setSourceChoice('derived');
        const match = /^\/community\/(\d+)\|/.exec(captured.origin.key);
        if (match) {
          try {
            const detail = await fetchLibraryDetail(Number(match[1]), { force: true }); assertCurrent(task, owner);
            const sourceLib = detail.library;
            setCreator(sourceLib.source_type === 'reupload' ? sourceLib.original_creator ?? '' : detail.owner?.username ?? '');
            setCreatorId(sourceLib.original_creator_id ?? undefined);
            setSourceUrl(sourceLib.source_url || new URL(`/community/${sourceLib.id}/${captured.origin.key.split('|').slice(1).join('|').split('/').map(encodeURIComponent).join('/')}`, getPublicSiteOrigin()).href);
            setLicense(sourceLib.license_info ?? '');
          } catch { /* 未知授权保留必填字段，用户可补充；不擅自赋予转载权限。 */ }
        }
      }
    } catch (failure) { if (isCurrent(task, owner)) setError(failure instanceof Error ? failure.message : '成品生成失败'); }
    finally { if (isCurrent(task, owner)) markBusy(''); }
  };
  const source: WorkshopProvenance = { sourceType: sourceChoice === 'original' ? 'original' : 'derived', ...(sourceChoice === 'derived' ? { originalCreator: creator.trim(), ...(creatorId ? { originalCreatorId: creatorId } : {}), sourceUrl: sourceUrl.trim(), licenseInfo: license.trim() } : {}) };
  const choices = sourceChoice ? libraries.filter(lib => compatibleWorkshopLibrary(lib, source)) : [];
  const selected = choices.find(lib => String(lib.id) === target);
  const effectiveTarget = selected ? target : 'new';
  const save = async () => {
    if (busyRef.current || !snapshot || !sourceChoice || uncertain || !controller.current) return;
    setError(''); markBusy('正在准备上传…');
    const task = controller.current, owner = session.current;
    try {
      assertCurrent(task, owner); validateWorkshopProvenance(source);
      if (effectiveTarget === 'new' && (!name.trim() || name.trim().length > 60)) throw new Error('请填写私人音效库名称（1–60字）');
      const result = await saveWorkshopSnapshot({ ...snapshot, filename }, source,
        effectiveTarget === 'new' ? { kind: 'new', name } : { kind: 'existing', libraryId: selected!.id },
        { signal: task.signal, assertCurrent: () => assertCurrent(task, owner), progress: markBusy });
      assertCurrent(task, owner); setSuccess({ name: result.library.library_name, pending: result.pending });
      void useStore.getState().fetchMine();
      void useStore.getState().fetchLibraries();
      if (selected && !result.pending) void useStore.getState().refreshCommunityFiles(selected.id).catch(() => {});
    } catch (failure) {
      if (isCurrent(task, owner)) {
        setError(failure instanceof Error ? failure.message : '保存失败，请重试');
        if (failure instanceof WorkshopSaveUncertainError) setUncertain(true);
      }
    } finally { if (isCurrent(task, owner)) markBusy(''); }
  };
  const close = (next: boolean) => {
    if (busyRef.current) return;
    setOpen(next);
    if (!next) { controller.current?.abort(); session.current = ''; setSnapshot(null); }
  };
  const builtIn = snapshot?.origin?.kind === 'drum';
  return <>
    {user ? <button type="button" className={`workshop-cloud-trigger ${className}`} data-testid="workshop-cloud-save" disabled={disabled || !!busy} onClick={() => void begin()}><CloudUpload size={16} />{currentTrack ? '保存当前音效' : '保存到云端'}</button>
      : <a className={`workshop-cloud-trigger ${className}`} data-testid="workshop-cloud-save" href={loginUrlFor('/workshop')} title={currentTrack ? '登录后将当前音效保存到自己的云端音效库' : undefined}><CloudUpload size={16} />{currentTrack ? '登录保存当前音效' : '登录后保存云端'}</a>}
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="workshop-cloud-dialog" showCloseButton={!busy}>
        <DialogHeader><DialogTitle><CloudUpload size={20} />保存到我的音效库</DialogTitle><DialogDescription>新建音效库默认私密。</DialogDescription></DialogHeader>
        {success ? <div className="workshop-cloud-success" role="status"><Check size={28} /><strong>已保存至「{success.name}」</strong><p>{success.pending ? '已提交审核，审核通过前仅自己可见。' : '可在个人主页的音效库中找到。'}</p><button type="button" onClick={() => close(false)}>完成</button></div>
          : <div className="workshop-cloud-form">
            {snapshot && <>
              <label>音效文件名<input aria-label="音效文件名" maxLength={128} disabled={!!busy} value={filename} onChange={event => setFilename(event.target.value)} /></label>
              <label>来源声明<AppSelect aria-label="来源声明" disabled={!!busy || builtIn} value={sourceChoice} onChange={event => { setSourceChoice(event.target.value as SourceChoice); setTarget('new'); }}><option value="">请选择来源</option><option value="original">我的原创音效</option><option value="derived">使用已有素材加工</option></AppSelect></label>
              {sourceChoice === 'derived' && <div className="workshop-cloud-source">
                <label>原作者<input aria-label="原作者" value={creator} maxLength={60} disabled={!!busy || builtIn} onChange={event => { setCreator(event.target.value); setCreatorId(undefined); setTarget('new'); }} /></label>
                <label>素材来源链接<input aria-label="素材来源链接" type="url" value={sourceUrl} disabled={!!busy || builtIn} onChange={event => { setSourceUrl(event.target.value); setTarget('new'); }} /></label>
                <label>素材授权说明<textarea aria-label="素材授权说明" rows={2} maxLength={500} value={license} disabled={!!busy || builtIn} onChange={event => { setLicense(event.target.value); setTarget('new'); }} /></label>
              </div>}
              <label>保存位置<AppSelect aria-label="保存位置" value={effectiveTarget} disabled={!!busy || loading} onChange={event => setTarget(event.target.value)}><option value="new">新建私人音效库</option>{choices.map(lib => <option key={lib.id} value={String(lib.id)}>{lib.library_name} · {lib.visibility === 'private' ? '私密' : '公开'}</option>)}</AppSelect></label>
              {loading && <p role="status">正在加载自己的音效库…</p>}
              {listError && <p className="workshop-cloud-error" role="alert">{listError}<button disabled={!!busy} onClick={() => controller.current && void refreshLibraries(controller.current, session.current)}>重试列表</button></p>}
              {effectiveTarget === 'new' ? <label>私人音效库名称<input aria-label="私人音效库名称" maxLength={60} disabled={!!busy} value={name} onChange={event => setName(event.target.value)} /></label>
                : <p className="workshop-cloud-note"><Lock size={13} />追加到{selected!.visibility === 'private' ? '私人' : '公开'}库，保留现有文件；同名音效会提示改名。</p>}
              {sourceChoice === 'derived' && <p className="workshop-cloud-note">保留素材署名与授权。已有库需使用相同来源声明；加工素材按站内规则审核。</p>}
            </>}
            {busy && <p className="workshop-cloud-progress" role="status"><LoaderCircle size={16} />{busy}</p>}
            {error && <p className="workshop-cloud-error" role="alert">{error}</p>}
            <div className="workshop-cloud-actions"><button type="button" disabled={!!busy} onClick={() => close(false)}>{uncertain ? '关闭并检查个人主页' : '取消'}</button><button type="button" className="workshop-cloud-confirm" disabled={!!busy || !!snapshot && !sourceChoice || uncertain} onClick={() => snapshot ? void save() : void begin()}>{busy ? '保存中…' : snapshot ? '保存 WAV' : '重新生成'}</button></div>
          </div>}
      </DialogContent>
    </Dialog>
  </>;
}
