import { HsbCheckbox } from '@/components/ui';
import { useCallback, useEffect, useId, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent } from 'react';
import { Check, Cloud, Download, FolderOpen, Image as ImageIcon, Plus, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import { postDesktopMessage, subscribeDesktopHostMessages } from '../lib/desktopBridge';
import { fetchDesktopLocalSkins, isDesktopLocalSkinsEnabled, type DesktopLocalSkinsListResponse } from '../lib/desktopLocalSkins';
import { DesktopLocalSkinsPanel } from './DesktopLocalSkinsPanel';
import type { PresenceState } from '../lib/usePresence';
import { EDITOR_MODAL_ATTR, editorModalAttr, useModalEscape } from './editorModal';
import { BUILTIN_SKINS, type BuiltinSkinDescriptor } from './skin/builtinSkins';
import type { ImportedSkin } from './skin/types';
import { useCustomSkin } from './skin/useCustomSkin';
import { useCloudSkins } from './skin/useCloudSkins';
import './SkinDialog.css';

interface SkinDialogProps {
  presence?: PresenceState;
  onClose: () => void;
}

/** Object URLs belong to this preview only; removing or closing a row releases them. */
function PreviewImage({ blob }: { blob: Blob }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return <img ref={image} alt="" draggable={false} />;
}

function previewFile(skin: ImportedSkin, name: string): Blob | undefined {
  const entries = Object.entries(skin.files);
  return entries.find(([path]) => new RegExp(`^${name}@2x\\.(png|jpe?g|webp)$`, 'i').test(path))?.[1]
    ?? entries.find(([path]) => new RegExp(`^${name}\\.(png|jpe?g|webp)$`, 'i').test(path))?.[1];
}

function SkinPreview({ skin }: { skin?: ImportedSkin }) {
  const circle = skin ? previewFile(skin, 'hitcircle') : undefined;
  const overlay = skin ? previewFile(skin, 'hitcircleoverlay') : undefined;
  return <div className="skin-preview" aria-hidden="true">
    {circle ? <PreviewImage blob={circle} /> : <span className="skin-preview-circle" />}
    <span className="skin-preview-number">1</span>
    {overlay && <PreviewImage blob={overlay} />}
  </div>;
}

function BuiltinSkinPreview({ skin }: { skin: BuiltinSkinDescriptor }) {
  return <div className="skin-preview" aria-hidden="true">
    <img src={skin.previewCircleUrl} alt="" draggable={false} />
    <img src={skin.previewDigitUrl} alt="" draggable={false} style={{ width: '39%', height: '39%' }} />
    <img src={skin.previewOverlayUrl} alt="" draggable={false} />
  </div>;
}

export function SkinDialog({ presence = 'open', onClose }: SkinDialogProps) {
  const local = useCustomSkin();
  const { skins, selectedId, activeLocalSkin, loading, error, notice, useSkinSounds, setUseSkinSounds, importFile, select, remove, reload, activateDesktopLocalSkin, importDesktopLocalSkin } = local;
  const { cloudSkins, cloudLoading, cloudBusy, cloudError, loggedIn, upload, download, removeCloud, reloadCloud } = useCloudSkins(local);
  const desktopLocalEnabled = isDesktopLocalSkinsEnabled();
  const [desktopList, setDesktopList] = useState<DesktopLocalSkinsListResponse | null>(null);
  const [desktopLoading, setDesktopLoading] = useState(false);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [desktopRevision, setDesktopRevision] = useState(1);
  const [desktopFilteredCount, setDesktopFilteredCount] = useState<number | null>(null);
  const [dialogDragOver, setDialogDragOver] = useState(false);
  const busy = local.busy || cloudBusy;
  const [location, setLocation] = useState<'local' | 'desktop-local' | 'cloud'>('local');
  const desktopLoadSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      desktopLoadSeqRef.current += 1;
    };
  }, []);

  const reloadDesktopLocal = useCallback(async () => {
    if (!desktopLocalEnabled) return;
    const seq = ++desktopLoadSeqRef.current;
    setDesktopLoading(true);
    setDesktopError(null);
    try {
      const result = await fetchDesktopLocalSkins();
      if (!mountedRef.current || seq !== desktopLoadSeqRef.current) return;
      setDesktopList(result);
      setDesktopRevision((r) => r + 1);
    } catch (err) {
      if (!mountedRef.current || seq !== desktopLoadSeqRef.current) return;
      setDesktopError(err instanceof Error ? err.message : '读取本地皮肤目录失败');
    } finally {
      if (mountedRef.current && seq === desktopLoadSeqRef.current) {
        setDesktopLoading(false);
      }
    }
  }, [desktopLocalEnabled]);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deletingCloud, setDeletingCloud] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const opened = presence !== 'closed';
  const disabled = busy || loading;
  const hasAnySelected = selectedId !== null || activeLocalSkin !== null;
  const skinSoundsAvailable = activeLocalSkin
    ? activeLocalSkin.hasSounds
    : Object.keys(skins.find(skin => skin.id === selectedId)?.files ?? {}).some(path => /\.(wav|ogg|mp3)$/i.test(path));

  useEffect(() => {
    if (!opened || !desktopLocalEnabled) return;
    let active = true;
    queueMicrotask(() => {
      if (active) void reloadDesktopLocal();
    });
    const unsub = subscribeDesktopHostMessages((msg) => {
      if (msg.type === 'localSkinsFolderChanged') {
        void reloadDesktopLocal();
      }
    }, ['localSkinsFolderChanged', 'localSkinsFolderCancelled']);
    return () => {
      active = false;
      unsub();
    };
  }, [opened, desktopLocalEnabled, reloadDesktopLocal]);

  const onDialogDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files') && event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (disabled) {
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.dataTransfer.dropEffect = 'copy';
    if (!dialogDragOver) setDialogDragOver(true);
  };
  const onDialogDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!root.current?.contains(event.relatedTarget as Node | null)) setDialogDragOver(false);
  };
  const onDialogDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files') && event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    setDialogDragOver(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    const skinArchive = files.find((f) => /\.(osk|zip)$/i.test(f.name));
    if (skinArchive) {
      setLocation('local');
      setDeleting(null);
      void importFile(skinArchive);
    }
  };
  const close = () => { if (!busy) onClose(); };
  useModalEscape(opened, () => deleting ? setDeleting(null) : deletingCloud ? setDeletingCloud(null) : close(), busy);

  useEffect(() => {
    if (!opened) return;
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [opened]);

  const trapFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const nodes = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([type="file"]),summary') ?? [])];
    const first = nodes[0], last = nodes.at(-1);
    if (!first) { event.preventDefault(); root.current?.focus(); }
    else if (!nodes.includes(document.activeElement as HTMLElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };

  return <div className="skin-overlay anim-overlay" data-state={presence} data-wheel-scroll
    {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(presence) }} onClick={close}>
    <div ref={root} className={`skin-dialog anim-dialog ${dialogDragOver ? 'is-drag-over' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}
      aria-busy={busy || loading} tabIndex={-1} data-state={presence}
      data-testid="skin-dialog" onClick={event => event.stopPropagation()} onKeyDown={trapFocus}
      onDragOver={onDialogDragOver} onDragLeave={onDialogDragLeave} onDrop={onDialogDrop}>
      <header className="skin-dialog-header">
        <h2 id={titleId}>自定义皮肤</h2>
        <button ref={closeButton} type="button" className="skin-icon-button" aria-label="关闭皮肤窗口" disabled={busy} onClick={close}><X size={19} /></button>
      </header>

      <div className="skin-location" aria-label="皮肤保存位置">
        <button type="button" aria-pressed={location === 'local'} disabled={busy} onClick={() => { setLocation('local'); setDeletingCloud(null); }} data-testid="skin-tab-local">本机皮肤 <span>{skins.length}</span></button>
        {desktopLocalEnabled && <button type="button" aria-pressed={location === 'desktop-local'} disabled={busy} onClick={() => { setLocation('desktop-local'); setDeleting(null); setDeletingCloud(null); void reloadDesktopLocal(); }} data-testid="skin-tab-desktop-local"><FolderOpen size={14} />osu! 本地皮肤 <span>{desktopList?.skins.length ?? 0}</span></button>}
        <button type="button" aria-pressed={location === 'cloud'} disabled={busy} onClick={() => { setLocation('cloud'); setDeleting(null); void reloadCloud(); }} data-testid="skin-tab-cloud"><Cloud size={14} />云端皮肤 <span>{cloudSkins.length}</span></button>
      </div>

      {location === 'local' && <div className="skin-actions">
        <input ref={input} type="file" accept=".osk,.zip" hidden data-testid="skin-file-input" disabled={disabled} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) { setDeleting(null); void importFile(file); }
        }} />
        <button type="button" className="skin-button skin-button-primary" disabled={disabled} onClick={() => input.current?.click()} data-testid="skin-import">
          <Plus size={16} />{busy ? '正在处理…' : '添加皮肤'}
        </button>
        <span className="skin-file-types">.osk ／ .zip</span>
        <button type="button" className="skin-button skin-reset" disabled={disabled || !hasAnySelected} onClick={() => { setDeleting(null); void select(null); }} data-testid="skin-reset"><RotateCcw size={14} />恢复默认</button>
      </div>}

      {location === 'local' && <label className="skin-sounds-option"
        title={`${skinSoundsAvailable ? '' : '当前皮肤没有可用的自定义音效，将使用官方默认音效。'}开启时谱面指定的音效优先，缺少时使用皮肤音效，再回退官方默认音效；关闭只停用皮肤音效，不改变皮肤外观或谱面。`}>
        <HsbCheckbox checked={useSkinSounds} disabled={local.busy || loading}
          onChange={event => { void setUseSkinSounds(event.target.checked); }} data-testid="skin-sounds-toggle" />
        使用皮肤音效
      </label>}

      {error && <div className="skin-message skin-error" role="alert"><span>{error}</span><button type="button" className="skin-text-button" disabled={disabled} onClick={() => void reload()}>重新读取</button></div>}
      {location === 'local' && cloudError && <div className="skin-message skin-error" role="alert"><span>{cloudError}</span><span>可再次点击上传重试。</span></div>}
      <div className="skin-status" role="status" aria-live="polite">{loading ? '正在读取本机皮肤…' : busy ? '正在处理皮肤，请稍等。' : notice ?? ''}</div>

      {location === 'local' ? <div className="skin-list" aria-label="本机可用皮肤">
        {activeLocalSkin && <div className="skin-active-local-banner" data-testid="skin-active-local-banner">
          <span>当前正在使用 osu! 本地皮肤「{activeLocalSkin.name}」</span>
          {desktopLocalEnabled && <button type="button" className="skin-text-button" disabled={busy} onClick={() => setLocation('desktop-local')}>前往查看</button>}
        </div>}
        <div className={`skin-row ${!hasAnySelected ? 'skin-row-selected' : ''}`}>
          <SkinPreview />
          <div className="skin-info"><h3>HitsoundBox 默认</h3></div>
          <button type="button" className="skin-button skin-use" disabled={disabled || !hasAnySelected} aria-pressed={!hasAnySelected} onClick={() => { setDeleting(null); void select(null); }} data-testid="skin-use-default">{!hasAnySelected ? <><Check size={14} />使用中</> : '使用'}</button>
        </div>
        {BUILTIN_SKINS.map(builtin => {
          const selected = selectedId === builtin.id && activeLocalSkin === null;
          return <div className={`skin-row ${selected ? 'skin-row-selected' : ''}`} key={builtin.id} data-testid="skin-builtin-row" data-skin-id={builtin.id}>
            <BuiltinSkinPreview skin={builtin} />
            <div className="skin-info"><h3 title={builtin.name}>{builtin.name}</h3><p title={builtin.author}>{builtin.author}</p></div>
            <button type="button" className="skin-button skin-use" disabled={disabled || selected} aria-pressed={selected} onClick={() => { setDeleting(null); void select(builtin.id); }} data-testid={`skin-use-${builtin.id}`}>{selected ? <><Check size={14} />使用中</> : '使用'}</button>
          </div>;
        })}
        {skins.map(skin => {
          const selected = skin.id === selectedId;
          return <div className={`skin-row-wrap ${selected ? 'skin-row-wrap-selected' : ''}`} key={skin.id} data-testid="skin-row" data-skin-id={skin.id}>
            <div className="skin-row">
              <SkinPreview skin={skin} />
              <div className="skin-info"><h3 title={skin.name}>{skin.name}</h3><p title={skin.author}>{skin.author || '未注明作者'}</p></div>
              <div className="skin-row-actions">
                <button type="button" className="skin-button skin-use" disabled={disabled || selected} aria-pressed={selected} onClick={() => { setDeleting(null); void select(skin.id); }} data-testid="skin-use">{selected ? <><Check size={14} />使用中</> : '使用'}</button>
                <button type="button" className="skin-icon-button" disabled={disabled || !loggedIn} aria-label={`上传皮肤「${skin.name}」到云端`} title={loggedIn ? '上传到云端，保留本机副本' : '登录后可上传到云端'} onClick={() => { setDeleting(null); void upload(skin.id); }} data-testid="skin-upload"><Upload size={16} /></button>
                <button type="button" className="skin-icon-button skin-delete" disabled={disabled} aria-label={`删除皮肤「${skin.name}」`} onClick={() => setDeleting(deleting === skin.id ? null : skin.id)} data-testid="skin-delete"><Trash2 size={16} /></button>
              </div>
            </div>
            {deleting === skin.id && <div className="skin-delete-confirm" role="group" aria-label={`确认删除「${skin.name}」`}>
              <p>{selected ? '仅删除本机副本并恢复默认皮肤。云端副本保留。' : '仅删除本机副本，云端副本保留。'}</p>
              <div><button type="button" className="skin-button" disabled={busy} onClick={() => setDeleting(null)}>取消</button><button type="button" className="skin-button skin-button-danger" disabled={busy} onClick={() => { void remove(skin.id).then(() => setDeleting(null)); }} data-testid="skin-delete-confirm">删除皮肤</button></div>
            </div>}
            {skin.warnings.length > 0 && <details className="skin-warnings"><summary>导入说明（{skin.warnings.length}）</summary><ul>{skin.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
          </div>;
        })}
        {!loading && !skins.length && <div className="skin-empty"><ImageIcon size={21} aria-hidden="true" /><p>还没有自定义皮肤</p><span>点击「添加皮肤」选择本机皮肤包，或切换至「osu! 本地皮肤」直接读取电脑里的皮肤。</span></div>}
      </div> : location === 'desktop-local' && desktopLocalEnabled ? <DesktopLocalSkinsPanel
        list={desktopList}
        listLoading={desktopLoading}
        listError={desktopError}
        revision={desktopRevision}
        busy={busy}
        activeLocalSkin={activeLocalSkin}
        useSkinSounds={useSkinSounds}
        skinSoundsAvailable={skinSoundsAvailable}
        hasAnySelected={hasAnySelected}
        onUseSkinSounds={(enabled) => { void setUseSkinSounds(enabled); }}
        onChooseFolder={() => { postDesktopMessage({ type: 'chooseLocalSkinsFolder' }); }}
        onRefresh={() => { void reloadDesktopLocal(); }}
        onUseLocal={(folder, skinKey) => { void activateDesktopLocalSkin(folder, skinKey); }}
        onSaveToLocal={(skinKey) => { void importDesktopLocalSkin(skinKey); }}
        onResetDefault={() => { void select(null); }}
        onFilteredCountChange={setDesktopFilteredCount}
      /> : <div className="skin-cloud-section">
        <div className="skin-cloud-heading" style={{ justifyContent: 'flex-end' }}><button type="button" className="skin-text-button" disabled={busy || cloudLoading || !loggedIn} onClick={() => void reloadCloud()} data-testid="skin-cloud-refresh">刷新</button></div>
        {!loggedIn ? <div className="skin-empty"><Cloud size={21} aria-hidden="true" /><p>登录后管理云端皮肤</p><span>本机皮肤仍可导入、长期保存和使用。</span></div> : <>
          {cloudError && <div className="skin-message skin-error" role="alert"><span>{cloudError}</span><button type="button" className="skin-text-button" disabled={busy || cloudLoading} onClick={() => void reloadCloud()}>重试</button></div>}
          {cloudLoading && <p className="skin-status" role="status">正在读取云端皮肤…</p>}
          <div className="skin-list" aria-label="云端皮肤">
            {cloudSkins.map(skin => <div className="skin-row-wrap" key={skin.id} data-testid="skin-cloud-row" data-skin-id={skin.id}>
              <div className="skin-row"><div className="skin-cloud-symbol" aria-hidden="true"><Cloud size={25} /></div>
                <div className="skin-info"><h3 title={skin.name}>{skin.name}</h3><p title={skin.author}>{skin.author || '未注明作者'}</p></div>
                <div className="skin-row-actions"><button type="button" className="skin-button" disabled={busy || cloudLoading} onClick={() => { setDeletingCloud(null); void download(skin.id); }} data-testid="skin-download"><Download size={14} />保存到本机</button>
                  <button type="button" className="skin-icon-button skin-delete" disabled={busy || cloudLoading} aria-label={`删除皮肤「${skin.name}」的云端副本`} onClick={() => setDeletingCloud(deletingCloud === skin.id ? null : skin.id)} data-testid="skin-cloud-delete"><Trash2 size={16} /></button></div>
              </div>
              {deletingCloud === skin.id && <div className="skin-delete-confirm" role="group" aria-label={`确认删除「${skin.name}」的云端副本`}><p>仅删除云端副本。本机副本和当前使用的皮肤保留。</p><div><button type="button" className="skin-button" disabled={busy} onClick={() => setDeletingCloud(null)}>取消</button><button type="button" className="skin-button skin-button-danger" disabled={busy} onClick={() => { void removeCloud(skin.id).then(() => setDeletingCloud(null)); }} data-testid="skin-cloud-delete-confirm">删除云端副本</button></div></div>}
            </div>)}
          </div>
          {!cloudLoading && !cloudError && !cloudSkins.length && <div className="skin-empty"><Cloud size={21} aria-hidden="true" /><p>还没有云端皮肤</p><span>在「本机皮肤」中点击上传图标，手动备份。</span></div>}
        </>}
      </div>}

      <footer className="skin-dialog-footer"><span>{location === 'local' ? `${skins.length} 套本机皮肤` : location === 'desktop-local' ? (desktopFilteredCount !== null && desktopList && desktopFilteredCount !== desktopList.skins.length ? `显示 ${desktopFilteredCount} / ${desktopList.skins.length} 套本地皮肤` : `${desktopList?.skins.length ?? 0} 套本地皮肤`) : `${cloudSkins.length} 套云端皮肤`}</span><button type="button" className="skin-button" disabled={busy} onClick={close}>完成</button></footer>
    </div>
  </div>;
}
