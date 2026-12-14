import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import type { CloudApi, CloudSaveList } from './cloud/cloudApi';
import { useCloudVersions } from './useCloudVersions';
import type { TransferApi, TransferRecipient } from './cloud/transferApi';
import { usePresence } from '../lib/usePresence';
import { EDITOR_MODAL_ATTR, editorModalAttr, useModalEscape } from './editorModal';
import { AppSelect } from '@/components/ui/app-select';

interface SendMapDialogProps {
  open: boolean;
  userId: number | null;
  api: TransferApi;
  cloudApi: CloudApi;
  saves: CloudSaveList | null;
  error?: string | null;
  currentFileKey?: string | null;
  onClose: () => void;
  onRefresh?: () => void;
  onLoadMore?: () => Promise<void>;
}
const button = 'h-9 rounded-md px-4 text-[13px] text-zinc-300 hover:bg-[#28243c] disabled:opacity-40';

export function SendMapDialog(props: SendMapDialogProps) {
  const presence = usePresence(props.open);
  const [saveId, setSaveId] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [readingFiles, setReadingFiles] = useState(false);
  const files = useMemo(() => [...new Map([...(props.saves?.currentFile ? [props.saves.currentFile] : []), ...(props.saves?.saves ?? [])].map(file => [file.fileKey, file])).values()], [props.saves]);
  const fileKey = files.some(file => file.fileKey === selectedFile) ? selectedFile
    : files.find(file => file.fileKey === props.currentFileKey)?.fileKey ?? files[0]?.fileKey ?? null;
  const versions = useCloudVersions(props.cloudApi, props.userId ?? 0, props.open ? fileKey : null, files.find(file => file.fileKey === fileKey)?.id);
  const shownSaves = versions.saves.length ? versions.saves : files.filter(file => file.fileKey === fileKey);
  const effectiveSaveId = shownSaves.some((s) => s.id === saveId) ? saveId : (shownSaves[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<TransferRecipient[]>([]);
  const [selected, setSelected] = useState<TransferRecipient | null>(null);
  const [searching, setSearching] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionKey = `${props.open ? '1' : '0'}:${props.userId ?? ''}`;
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    setSending(false);
    setSearching(false);
    setUsers([]);
    setSelected(null);
    setError(null);
    if (!props.open) setQuery('');
  }
  const root = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const generation = useRef(0);
  const sendLifecycle = useRef({ epoch: 0 });
  const opened = props.open && presence.state !== 'closed';
  useModalEscape(opened, props.onClose, sending);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const instance = sendLifecycle.current;
    instance.epoch++;
    busyRef.current = false;
    return () => { instance.epoch++; };
  }, [props.open, props.userId]);
  useEffect(() => { if (sending) root.current?.focus(); }, [sending]);

  useEffect(() => {
    if (!props.open) return;
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [props.open]);
  useEffect(() => {
    const token = ++generation.current;
    const abort = new AbortController();
    if (!props.open || !props.userId || !query.trim()) return;
    const timer = window.setTimeout(() => {
      void props.api.findRecipients(query, abort.signal).then((found) => {
        if (generation.current === token && !abort.signal.aborted) setUsers(found);
      }).catch((e: unknown) => {
        if (!abort.signal.aborted && generation.current === token) setError(e instanceof Error ? e.message : '查找失败，请重试');
      }).finally(() => { if (generation.current === token && !abort.signal.aborted) setSearching(false); });
    }, 300);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [query, props.open, props.userId, props.api]);
  const send = async () => {
    if (busyRef.current || !selected || !effectiveSaveId || !props.userId) return;
    const epoch = sendLifecycle.current.epoch;
    const current = () => epoch === sendLifecycle.current.epoch;
    busyRef.current = true; setSending(true); setError(null);
    try {
      await props.api.send(effectiveSaveId, selected.osuId);
      if (!current()) return;
      toast.success(`已发送给 ${selected.username}`);
      props.onClose(); setQuery(''); setSelected(null);
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : '发送失败，请重试'); }
    finally { if (current()) { busyRef.current = false; setSending(false); } }
  };
  const trapFocus = (event: React.KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const nodes = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)') ?? [])];
    const first = nodes[0], last = nodes.at(-1);
    if (!first) { event.preventDefault(); root.current?.focus(); }
    else if (!nodes.includes(document.activeElement as HTMLElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  if (!presence.value) return null;
  return <div className="anim-overlay fixed inset-0 z-60 flex items-center justify-center bg-black/60 p-4" data-state={presence.state}
    {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(presence.state) }} data-wheel-scroll onClick={() => !sending && props.onClose()}>
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="send-map-title" className="anim-dialog flex max-h-[calc(100dvh-32px)] w-[min(520px,100%)] flex-col overflow-y-auto rounded-xl border border-[#2f2c49] bg-[#151322] p-5 shadow-2xl shadow-black/60"
      data-state={presence.state} data-testid="send-map-dialog" onClick={(e) => e.stopPropagation()} onKeyDown={trapFocus}>
      <div className="flex items-center justify-between gap-3"><h2 id="send-map-title" className="text-[15px] font-semibold text-zinc-100">发送给玩家</h2>
        <button ref={closeRef} aria-label="关闭发送窗口" className="rounded p-1 text-zinc-400 hover:bg-[#28243c]" disabled={sending} onClick={props.onClose}><X size={18} /></button></div>
      {!props.userId ? <p className="mt-4 text-[13px] text-zinc-400">请先登录，再发送云端保存的地图。</p> : <>
        <label className="mt-5 text-[12px] text-zinc-400" htmlFor="send-map-file">云端文件</label>
        <AppSelect id="send-map-file" value={fileKey ?? ''} disabled={sending || !files.length} onChange={e => { setSelectedFile(e.target.value); setSaveId(''); }}
          className="mt-2 h-10 w-full min-w-0 rounded-md border border-[#3c375b] bg-[#1b192e] px-2 text-[12px] text-zinc-200" data-testid="send-map-file">
          {!files.length && <option value="">{props.saves ? '还没有云端保存的文件' : '正在读取云端文件…'}</option>}
          {files.map(file => <option key={file.fileKey} value={file.fileKey}>{file.name}</option>)}
        </AppSelect>
        {props.saves?.nextCursor && <button className={button} disabled={sending || readingFiles} onClick={() => {
          if (!props.onLoadMore || readingFiles) return;
          setReadingFiles(true);
          void props.onLoadMore().finally(() => { if (mountedRef.current) setReadingFiles(false); });
        }} data-testid="send-map-more-files">{readingFiles ? '正在读取…' : '加载更多文件'}</button>}
        <label className="mt-3 text-[12px] text-zinc-400" htmlFor="send-map-save">保存版本</label>
        <AppSelect id="send-map-save" value={effectiveSaveId} disabled={sending || !shownSaves.length} onChange={(e) => setSaveId(e.target.value)}
          className="mt-2 h-10 w-full min-w-0 rounded-md border border-[#3c375b] bg-[#1b192e] px-2 text-[12px] text-zinc-200" data-testid="send-map-save">
          {!shownSaves.length && <option value="">正在读取保存版本…</option>}
          {shownSaves.map((s) => <option key={s.id} value={s.id}>{s.name} ｜ {new Date(s.createdAt).toLocaleString('zh-CN')} ｜ {(s.size / 1048576).toFixed(1)} MB</option>)}
        </AppSelect>
        {versions.nextCursor && <button className={button} disabled={sending || versions.loading} onClick={() => void versions.loadMore()} data-testid="send-map-more-versions">加载更早版本</button>}
        {versions.error && <p className="mt-2 text-[12px] text-red-300">{versions.error} <button onClick={() => void (versions.nextCursor ? versions.loadMore() : versions.refresh())}>重试</button></p>}
        {props.error && <p className="mt-2 text-[12px] text-red-300">{props.error} <button onClick={props.onRefresh}>重试</button></p>}
        {props.saves && !props.saves.saves.length && <p className="mt-2 text-[12px] text-zinc-500">先通过「文件 → 保存」将地图保存到云端。</p>}
        <label className="mt-5 text-[12px] text-zinc-400" htmlFor="send-map-player">收件人</label>
        <input id="send-map-player" value={query} maxLength={100} disabled={sending} autoComplete="off" placeholder="输入 osu! ID 或玩家名字"
          className="mt-2 h-10 w-full rounded-md border border-[#3c375b] bg-[#1b192e] px-3 text-[13px] text-zinc-100 outline-none focus:border-[#ff66ab]"
          data-testid="send-map-player" onChange={(e) => {
            const next = e.target.value;
            setSelected(null);
            setUsers([]);
            setError(null);
            setQuery(next);
            setSearching(Boolean(props.open && props.userId && next.trim()));
          }} />
        <div className="mt-2 max-h-44 overflow-y-auto" role="status" aria-live="polite">
          {searching ? <p className="py-2 text-[12px] text-zinc-500">正在查找…</p> : query.trim() && !users.length && !error ? <p className="py-2 text-[12px] text-zinc-500">没有找到已在本站注册的玩家。</p> : null}
          {users.map((player) => <button key={player.osuId} disabled={sending} onClick={() => setSelected(player)} aria-pressed={selected?.osuId === player.osuId}
            className={`mt-1 flex w-full items-center gap-3 rounded-md border p-3 text-left ${selected?.osuId === player.osuId ? 'border-[#ff66ab] bg-[#26233a]' : 'border-transparent bg-[#1b192e] hover:bg-[#28243c]'}`} data-testid="send-map-recipient">
            {player.avatar && <img src={player.avatar} alt="" className="h-9 w-9 rounded-full" />}<span className="min-w-0"><span className="block truncate text-[13px] text-zinc-200">{player.username}</span><span className="text-[11px] text-zinc-500">osu! ID：{player.osuId}</span></span></button>)}
        </div>
        <p className="mt-4 text-[12px] leading-5 text-zinc-500">发送所选保存版本，待接收保留７天。</p>
      </>}
      {error && <p className="mt-3 text-[12px] text-red-300" role="alert">{error}</p>}
      <div className="mt-5 flex justify-end gap-2"><button className={button} disabled={sending} onClick={props.onClose}>取消</button>
        {props.userId && <button className="h-9 rounded-md bg-[#ff66ab] px-5 text-[13px] font-medium text-black hover:bg-[#ff7fb8] disabled:opacity-40" disabled={sending || !selected || !effectiveSaveId} onClick={() => void send()} data-testid="send-map-submit">{sending ? '正在发送…' : '发送'}</button>}</div>
    </div>
  </div>;
}
