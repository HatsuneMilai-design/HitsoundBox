import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './ui/button';

type Sample = { checked:number; invalid:number[] };
type Status = {
  runs:{ at:number; errors:string[]; sample:Sample; sessions:number }[];
  backupAt?:number;
  report?:{ at:number; runs:number; failed:number; checked:number; invalid:number; sessions:number };
  vault:boolean; webhook:boolean;
  archive?:{ at:number; objects:number; bytes:number; vaultBytes:number; dbBytes:number|null; copied:number; warnings:string[] };
};
const api = '/api/admin/operations';
const size = (bytes:number|null) => bytes == null ? '未取得' : (bytes / 1048576).toFixed(1)+' MiB';
const stamp = (at?:number) => at ? new Date(at).toLocaleString('zh-CN',{hour12:false}) : '暂无记录';
const labels:Record<string,string> = {
  backup:'元数据备份', cleanup:'清理', audio:'音效异常', inspection:'巡检', sessions:'会话清理',
  schema:'初始化', metadata:'谱面同步', notifications:'通知同步', index:'音效索引', webhook:'通知发送',
};

export function AdminOperationsPanel({ fetchJson, openBackup }: {
  fetchJson: <T>(url: string, init?: RequestInit) => Promise<T>;
  openBackup: () => void;
}) {
  const [data,setData] = useState<Status>();
  const [sample,setSample] = useState<Sample>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [now,setNow] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const load = useCallback(async (check = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    setError('');
    try {
      if (check) {
        const nextSample = await fetchJson<Sample>(api, { method: 'POST', signal: controller.signal });
        if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return;
        setSample(nextSample);
      } else {
        setSample(undefined);
      }
      const status = await fetchJson<Status>(api, { cache: 'no-store', signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return;
      setData(status);
      setNow(Date.now());
    } catch {
      if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return;
      setError('请求失败，请重新检查权限和网络。下方保留上次结果。');
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) {
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
      }
    }
  }, [fetchJson]);
  useEffect(() => {
    mountedRef.current = true;
    queueMicrotask(() => { if (mountedRef.current) void load(false); });
    const timer = window.setInterval(() => setNow(Date.now()),60000);
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      window.clearInterval(timer);
    };
  }, [load]);
  const latest = data?.runs[0];
  const report = data?.report;
  const archive = data?.archive;
  const stale = (at?:number, hours=26) => !at || now-at >= hours*3600000;
  return <div className="space-y-4 text-sm text-zinc-300">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="mr-auto font-semibold text-white">运维中心</h2>
      <Button disabled={busy} onClick={()=>void load()}>刷新</Button>
      <Button disabled={busy} onClick={()=>void load(true)}>立即抽检</Button>
      <a href="/admin/backup" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openBackup();
      }} className="text-pink-300 underline">备份与恢复</a>
    </div>
    <div aria-live="polite">
      {busy && '正在检查…'}
      {error && <span className="text-rose-300">{error}</span>}
      {sample && <p>手动抽检 {sample.checked} 项，异常 {sample.invalid.length} 项 {sample.invalid.join('、')}</p>}
    </div>
    {data && <>
      <div className="grid gap-3 sm:grid-cols-2">
        {([
          ['定时维护', !latest ? '等待首次运行' : stale(latest.at,.75) ? '超过 45 分钟未更新' : latest.errors.length ? '有异常' : '最近一次正常', stamp(latest?.at), !latest || stale(latest.at,.75) || !!latest.errors.length],
          ['站点元数据 ZIP',stamp(data.backupAt),'每日 03:00 起 · 保留最近 10 份（含手动）',stale(data.backupAt)],
          ['独立备份',data.vault ? stamp(archive?.at) : '未绑定私有桶',archive ? archive.objects+' 个对象 · 本次复制 '+archive.copied : 'D1 与音效文件',stale(archive?.at) || !!archive?.warnings.length],
          ['维护通知',data.webhook ? '已配置' : '未配置','仅显示 Webhook 配置状态',!data.webhook],
        ] as const).map(([title,value,note,warn])=><section key={title} className="rounded-[18px] border border-[var(--hsb-border-subtle)] bg-[linear-gradient(180deg,#1c192e_0%,#161325_100%)] p-4 shadow-[var(--hsb-shadow-apple-card)]">
          <h3 className="text-xs font-medium text-[var(--hsb-ink-3)]">{title}</h3>
          <p className={'my-2 font-[var(--hsb-font-display)] text-base font-semibold tabular-nums '+(warn?'text-amber-300':'text-emerald-300')}>{value}</p>
          <p className="text-xs text-[var(--hsb-ink-2)]">{note}</p>
        </section>)}
      </div>
      {archive && <p>上次归档时的容量&#x3000;D1 {size(archive.dbBytes)} · 源桶 {size(archive.bytes)} · 备份桶 {size(archive.vaultBytes)}</p>}
      {archive?.warnings.map(w=><p className="text-amber-300" key={w}>{w}</p>)}
      <h3 className="font-semibold text-white">每日简报 · {stamp(report?.at)}</h3>
      {report ? <p>过去 24 小时执行 {report.runs} 次，异常 {report.failed} 次。抽检 {report.checked} 项，异常 {report.invalid} 项。清理 {report.sessions} 个过期会话。</p> : <p>北京时间 09:00 后生成首份简报。</p>}
      <h3 className="font-semibold text-white">最近 12 次维护</h3>
      <div className="overflow-x-auto rounded-[16px] border border-[var(--hsb-border-subtle)] bg-[linear-gradient(180deg,#1c192e_0%,#161325_100%)] px-4 shadow-[var(--hsb-shadow-apple-card)]"><table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
        <thead><tr className="text-[var(--hsb-ink-3)]">{['时间','清理会话','抽检数','异常文件 ID','结果'].map(h=><th className="py-2.5 pr-4" key={h}>{h}</th>)}</tr></thead>
        <tbody>{data.runs.map(r=><tr key={r.at} className="border-t border-white/[0.07]">
          <td className="py-3 pr-4">{stamp(r.at)}</td><td>{r.sessions}</td><td>{r.sample.checked}</td>
          <td>{r.sample.invalid.join('、') || '—'}</td>
          <td className={r.errors.length?'text-amber-300':'text-emerald-300'}>{r.errors.map(e=>labels[e]??e).join('、') || '正常'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </div>;
}
