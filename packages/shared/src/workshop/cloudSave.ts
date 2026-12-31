import { zipSync } from 'fflate';
import type { CommunityLibrary } from '../types';
import { scanArchive } from '../lib/uploadArchive';
import { invalidateLibraryMutation } from '../lib/api';
import { BUILTIN_SOURCES, type SampleOrigin } from './drumSources';
import { encodeWav } from './pcm';
import { readWavMetadata } from './wavMetadata';

export interface WorkshopSnapshot { wav: Blob; filename: string; sourceKind: 'synth' | 'file' | 'drum' | 'library'; sourceName?: string; origin?: SampleOrigin }
export interface WorkshopProvenance { sourceType: 'original' | 'derived'; originalCreator?: string; originalCreatorId?: number; sourceUrl?: string; licenseInfo?: string }
export type WorkshopSaveTarget = { kind: 'new'; name: string } | { kind: 'existing'; libraryId: number };
export interface WorkshopSaveResult { library: CommunityLibrary; pending: boolean }
export class WorkshopSaveUncertainError extends Error {}

export function drumProvenance(origin?: SampleOrigin): WorkshopProvenance | null {
  if (origin?.kind !== 'drum') return null;
  const source = BUILTIN_SOURCES.find(item => item.id === origin.packId)!;
  return { sourceType: 'derived', originalCreator: source.author, sourceUrl: source.website,
    licenseInfo: `${source.license === 'CC0-1.0' ? '原素材 ' : ''}${source.license} ${source.licenseUrl}` };
}
export function compatibleWorkshopLibrary(lib: CommunityLibrary, source: WorkshopProvenance): boolean {
  if (lib.is_system || lib.status === 'hidden' || lib.verification_status === 'rejected') return false;
  if (source.sourceType === 'original') return (lib.source_type ?? 'original') === 'original';
  return lib.source_type === 'reupload' && (lib.original_creator ?? '') === (source.originalCreator ?? '') &&
    (lib.original_creator_id ?? null) === (source.originalCreatorId ?? null) && (lib.source_url ?? '') === (source.sourceUrl ?? '') &&
    (lib.license_info ?? '') === (source.licenseInfo ?? '');
}
export function validateWorkshopFilename(value: string): string {
  const name = value.trim();
  if (!name || name.length > 128 || Array.from(name).some(char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char)) || name === '.' || name === '..') throw new Error('文件名需为1–128个字符，不能包含路径或特殊符号');
  return /\.wav$/i.test(name) ? name : `${name}.wav`;
}
export function validateWorkshopProvenance(source: WorkshopProvenance): void {
  if (source.sourceType === 'original') return;
  if (!source.originalCreator?.trim() || source.originalCreator.length > 60) throw new Error('请填写原作者名称（1–60字）');
  if (!/^https?:\/\/\S+$/i.test(source.sourceUrl ?? '')) throw new Error('请填写素材来源链接（http/https）');
  if (!source.licenseInfo?.trim() || source.licenseInfo.length > 500) throw new Error('请填写素材授权说明（1–500字）');
}
/** 不重新编码PCM；未知导入素材的声明随成品保存在RIFF INFO，鼓组已由渲染入口保留完整署名。 */
export async function workshopWavBytes(snapshot: WorkshopSnapshot, source: WorkshopProvenance): Promise<Uint8Array<ArrayBuffer>> {
  const maxWavBytes = 20 * 1024 * 1024;
  if (!snapshot.wav.size || snapshot.wav.size > maxWavBytes) throw new Error('云端成品需为不超过20 MiB的WAV');
  const bytes = new Uint8Array(await snapshot.wav.arrayBuffer());
  readWavMetadata(bytes);
  if (source.sourceType !== 'derived' || snapshot.origin?.kind === 'drum') return bytes;
  const info = new Uint8Array(encodeWav([new Float32Array(0)], 44100, { IART: source.originalCreator, ICOP: source.licenseInfo,
    ICMT: `Source: ${source.sourceUrl}; Modified with osu! Sound Library audio workshop.` })).subarray(44);
  const pad = bytes.length % 2;
  if (bytes.length + pad + info.length > maxWavBytes) throw new Error('附加署名信息后 WAV 超过 20 MiB 上限');
  const result = new Uint8Array(bytes.length + pad + info.length); result.set(bytes); result.set(info, bytes.length + pad);
  new DataView(result.buffer).setUint32(4, result.length - 8, true);
  return result;
}

/** 每一步都核对打开窗口时的账号；过期账号的暂存由服务端租约回收，不向新账号发清理请求。 */
export async function saveWorkshopSnapshot(snapshot: WorkshopSnapshot, source: WorkshopProvenance, target: WorkshopSaveTarget,
  options: { signal: AbortSignal; assertCurrent(): void; fetcher?: typeof fetch; progress?(label: string): void }): Promise<WorkshopSaveResult> {
  const fetcher = options.fetcher ?? fetch;
  const check = () => { options.signal.throwIfAborted(); options.assertCurrent(); };
  const request = async (url: string, init?: RequestInit) => {
    check();
    const response = await fetcher(url, { ...init, credentials: 'same-origin', signal: options.signal });
    check();
    const data = await response.json().catch(() => null);
    check();
    if (!response.ok) throw Object.assign(new Error(data?.hint ?? data?.reasons?.[0] ?? data?.error ?? `HTTP ${response.status}`), { status: response.status });
    return data;
  };
  check(); validateWorkshopProvenance(source);
  const filename = validateWorkshopFilename(snapshot.filename);
  const wav = await workshopWavBytes(snapshot, source); check();
  const archive = new File([zipSync({ [filename]: wav }, { level: 0 }).slice()], 'workshop-sound.zip', { type: 'application/zip' });
  options.progress?.('正在上传成品…');
  let uploadId = '', committed = false, uncertain = false;
  try {
    const response = await scanArchive(archive, { fetcher, signal: options.signal });
    // 即使账号刚变化也先读出旧暂存ID；下面check会丢弃，绝不提交到新账号。
    const scan = await response.json().catch(() => null); uploadId = scan?.uploadId ?? '';
    check();
    if (!response.ok || !uploadId) throw new Error(scan?.reasons?.[0] ?? scan?.error ?? '成品未通过音频检查');
    options.progress?.('正在保存到音效库…');
    const url = target.kind === 'new' ? '/api/libraries' : `/api/libraries/${target.libraryId}/versions`;
    const body = target.kind === 'new' ? { uploadId, name: target.name.trim(), tags: '音效工坊', visibility: 'private', ...source } : { uploadId, append: true, ...source };
    let result: { library: CommunityLibrary; pending?: boolean };
    invalidateLibraryMutation(url);
    try {
      result = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!result?.library || typeof result.library.id !== 'number' || typeof result.library.library_name !== 'string') throw new Error('保存响应不完整');
    }
    catch (error) {
      // 未收到确定HTTP错误时，服务器可能已完成提交；不允许盲目重试造成重复私人库。
      if (!(error as { status?: number }).status) { uncertain = true; throw new WorkshopSaveUncertainError('保存结果尚未确认，请先在个人主页检查音效库；本机成品仍保留。'); }
      throw error;
    } finally { invalidateLibraryMutation(url); }
    committed = true;
    return { library: result.library, pending: result.pending ?? result.library.verification_status === 'pending' };
  } finally {
    if (uploadId && !committed && !uncertain) {
      try {
        check();
        await fetcher(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE', credentials: 'same-origin' });
      } catch { /* 账号变化／离开／清理失败：旧账号暂存保留到租约过期。 */ }
    }
  }
}
