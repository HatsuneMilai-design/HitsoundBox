import { useEffect, useMemo, useState } from 'react';
import { Check, Download, FolderOpen, Image as ImageIcon, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { HsbCheckbox } from '@/components/ui';
import {
  desktopLocalSkinPreviewUrl,
  type DesktopLocalSkinSummary,
  type DesktopLocalSkinsListResponse,
} from '../lib/desktopLocalSkins';

export interface ActiveLocalSkinState {
  folder: string;
  skinKey: string;
  name: string;
  warnings: string[];
  hasSounds: boolean;
}

export interface DesktopLocalSkinsPanelProps {
  list: DesktopLocalSkinsListResponse | null;
  listLoading: boolean;
  listError: string | null;
  revision: number;
  busy: boolean;
  activeLocalSkin: ActiveLocalSkinState | null;
  useSkinSounds: boolean;
  skinSoundsAvailable: boolean;
  hasAnySelected: boolean;
  onUseSkinSounds: (enabled: boolean) => void;
  onChooseFolder: () => void;
  onRefresh: () => void;
  onUseLocal: (folder: string, skinKey: string) => void;
  onSaveToLocal: (skinKey: string) => void;
  onResetDefault: () => void;
  onFilteredCountChange?: (count: number) => void;
}

function LocalSkinPreview({ skin, revision }: { skin: DesktopLocalSkinSummary; revision: number }) {
  const previewKey = `${skin.key}:${revision}`;
  const [failed, setFailed] = useState<{ key: string; circle: boolean; overlay: boolean }>({
    key: previewKey,
    circle: false,
    overlay: false,
  });
  const circleFailed = failed.key === previewKey && failed.circle;
  const overlayFailed = failed.key === previewKey && failed.overlay;

  return (
    <div className="skin-preview" aria-hidden="true">
      {skin.hasPreviewCircle && !circleFailed ? (
        <img
          src={desktopLocalSkinPreviewUrl(skin.key, 'hitcircle', revision)}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed((prev) => ({ key: previewKey, circle: true, overlay: prev.key === previewKey ? prev.overlay : false }))}
        />
      ) : (
        <span className="skin-preview-circle" />
      )}
      <span className="skin-preview-number">1</span>
      {skin.hasPreviewOverlay && !overlayFailed && (
        <img
          src={desktopLocalSkinPreviewUrl(skin.key, 'hitcircleoverlay', revision)}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed((prev) => ({ key: previewKey, circle: prev.key === previewKey ? prev.circle : false, overlay: true }))}
        />
      )}
    </div>
  );
}

export function DesktopLocalSkinsPanel(props: DesktopLocalSkinsPanelProps) {
  const {
    list,
    listLoading,
    listError,
    revision,
    busy,
    activeLocalSkin,
    useSkinSounds,
    skinSoundsAvailable,
    hasAnySelected,
    onUseSkinSounds,
    onChooseFolder,
    onRefresh,
    onUseLocal,
    onSaveToLocal,
    onResetDefault,
    onFilteredCountChange,
  } = props;

  const [query, setQuery] = useState('');
  const disabled = busy || listLoading;

  const filtered = useMemo(() => {
    const skins = list?.skins ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return skins;
    return skins.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.folderName.toLowerCase().includes(q) ||
        s.author.toLowerCase().includes(q),
    );
  }, [list, query]);

  useEffect(() => {
    onFilteredCountChange?.(filtered.length);
  }, [filtered.length, onFilteredCountChange]);

  const folderLabel = list?.folder || '尚未选择 osu! 皮肤文件夹';
  const folderMissing = Boolean(list?.folder && !list.exists);

  return (
    <div className="skin-desktop-local-section" data-testid="skin-desktop-local-section">
      <div className="skin-local-folder-box">
        <div className="skin-local-folder-path" title={list?.folder || ''}>
          <FolderOpen size={14} aria-hidden="true" />
          <span className={folderMissing ? 'is-missing' : ''} data-testid="skin-local-folder-path">
            {folderLabel}
          </span>
          {list?.autoDetected && list.exists && <em className="skin-local-badge">自动识别</em>}
          {folderMissing && <em className="skin-local-badge is-missing">目录不存在</em>}
        </div>
        <div className="skin-actions skin-local-folder-actions">
          <button
            type="button"
            className="skin-button skin-button-primary"
            disabled={disabled}
            onClick={onChooseFolder}
            data-testid="skin-local-choose-folder"
          >
            <FolderOpen size={15} />
            选择文件夹
          </button>
          <button
            type="button"
            className="skin-button"
            disabled={disabled}
            onClick={onRefresh}
            data-testid="skin-local-refresh"
          >
            <RefreshCw size={14} />
            刷新
          </button>
          <button
            type="button"
            className="skin-button skin-reset"
            disabled={disabled || !hasAnySelected}
            onClick={onResetDefault}
            data-testid="skin-local-reset"
          >
            <RotateCcw size={14} />
            恢复默认
          </button>
        </div>
      </div>

      <label
        className="skin-sounds-option"
        title={`${skinSoundsAvailable ? '' : '当前皮肤没有可用的自定义音效，将使用官方默认音效。'}开启时谱面指定的音效优先，缺少时使用皮肤音效，再回退官方默认音效；关闭只停用皮肤音效，不改变皮肤外观或谱面。`}
      >
        <HsbCheckbox
          checked={useSkinSounds}
          disabled={disabled}
          onCheckedChange={(checked) => onUseSkinSounds(checked)}
          data-testid="skin-local-sounds-toggle"
        />
        使用皮肤音效
      </label>

      {list && list.skins.length > 0 && (
        <div className="skin-local-search-wrap">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="skin-local-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索本地皮肤名称、文件夹或作者…"
            aria-label="搜索本地皮肤"
            data-testid="skin-local-search"
          />
          {query && (
            <button
              type="button"
              className="skin-icon-button skin-local-search-clear"
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {listError && (
        <div className="skin-message skin-error" role="alert">
          <span>{listError}</span>
          <button type="button" className="skin-text-button" disabled={disabled} onClick={onRefresh}>
            重试
          </button>
        </div>
      )}

      {listLoading && <p className="skin-status" role="status">正在扫描本地皮肤目录…</p>}

      {!listLoading && !listError && (!list?.folder || !list.exists) && (
        <div className="skin-empty">
          <FolderOpen size={21} aria-hidden="true" />
          <p>{!list?.folder ? '未自动检测到 osu! 皮肤目录' : '找不到已选择的皮肤目录'}</p>
          <span>点击「选择文件夹」选择 osu! 的 Skins 目录，或直接选择单个皮肤文件夹。</span>
        </div>
      )}

      {!listLoading && !listError && list?.exists && list.skins.length === 0 && (
        <div className="skin-empty">
          <ImageIcon size={21} aria-hidden="true" />
          <p>此目录下未找到可用的 osu! 皮肤</p>
          <span>请选择包含 skin.ini 或 osu!standard 物件图片／音效的目录（如 osu!\Skins）。</span>
        </div>
      )}

      {!listLoading && !listError && list?.exists && list.skins.length > 0 && filtered.length === 0 && (
        <div className="skin-empty">
          <Search size={21} aria-hidden="true" />
          <p>没有匹配的本地皮肤</p>
          <span>请更换搜索关键词，或点击清空查看全部 {list.skins.length} 套皮肤。</span>
        </div>
      )}

      {list?.exists && filtered.length > 0 && (
        <div className="skin-list" aria-label="osu! 本地皮肤列表">
          {filtered.map((skin) => {
            const selected = Boolean(
              activeLocalSkin &&
                activeLocalSkin.skinKey === skin.key &&
                (!activeLocalSkin.folder || activeLocalSkin.folder === list.folder),
            );
            const subtitle =
              skin.author && skin.folderName !== skin.name
                ? `${skin.author} · ${skin.folderName}`
                : skin.author || (skin.folderName !== skin.name ? skin.folderName : '未注明作者');
            return (
              <div
                className={`skin-row-wrap ${selected ? 'skin-row-wrap-selected' : ''}`}
                key={skin.key}
                data-testid="skin-local-row"
                data-skin-key={skin.key}
              >
                <div className="skin-row">
                  <LocalSkinPreview skin={skin} revision={revision} />
                  <div className="skin-info">
                    <h3 title={skin.name}>{skin.name}</h3>
                    <p title={subtitle}>{subtitle}</p>
                  </div>
                  <div className="skin-row-actions">
                    <button
                      type="button"
                      className="skin-button skin-use"
                      disabled={disabled || selected}
                      aria-pressed={selected}
                      onClick={() => onUseLocal(list.folder, skin.key)}
                      data-testid="skin-local-use"
                    >
                      {selected ? (
                        <>
                          <Check size={14} />
                          使用中
                        </>
                      ) : (
                        '使用'
                      )}
                    </button>
                    <button
                      type="button"
                      className="skin-icon-button"
                      disabled={disabled}
                      aria-label={`保存本地皮肤「${skin.name}」副本到本机`}
                      title="导入副本到「本机皮肤」（可再上传云端备份）"
                      onClick={() => onSaveToLocal(skin.key)}
                      data-testid="skin-local-save"
                    >
                      <Download size={16} />
                    </button>
                  </div>
                </div>
                {selected && activeLocalSkin && activeLocalSkin.warnings.length > 0 && (
                  <details className="skin-warnings">
                    <summary>导入说明（{activeLocalSkin.warnings.length}）</summary>
                    <ul>
                      {activeLocalSkin.warnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
