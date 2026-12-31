import type { Ref } from 'react';
import { ChevronDown, CircleCheck, CloudUpload, Disc3, LoaderCircle, Pencil, Repeat } from 'lucide-react';

type EditMode = 'sound' | 'objects';

function toDisplayText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function creatorProfileUrl(creatorName: string): string | null {
  if (!creatorName) return null;
  try {
    const encoded = encodeURIComponent(creatorName);
    return `https://osu.ppy.sh/users/${encoded}${/^\d+$/.test(creatorName) ? '?key=username' : ''}`;
  } catch {
    return null;
  }
}

/** Display-only workspace identity. The editor retains ownership of saving and mode changes. */
export function EditorModeBar({ difficultyRef, ...props }: {
  mode: EditMode;
  onMode: (mode: EditMode) => void;
  hasContent: boolean;
  title: string;
  artist: string;
  creator?: string;
  difficulty: string;
  onDifficulty: () => void;
  difficultyRef: Ref<HTMLButtonElement>;
  difficultyOpen: boolean;
  difficultyHotkey: string;
  save: { text: string; detail: string; tone: string };
  saving: boolean;
  onSave: () => void;
  hideSaveStatus?: boolean;
}) {
  const SaveIcon = props.saving ? LoaderCircle : props.save.tone === 'saved' ? CircleCheck : CloudUpload;
  const titleText = toDisplayText(props.title);
  const artistRaw = toDisplayText(props.artist);
  const artistName = artistRaw.trim();
  const creatorName = toDisplayText(props.creator).trim();
  const creatorUrl = creatorProfileUrl(creatorName);
  return (
    <div className="editor-mode-row">
      <div className="editor-mode-tabs" role="tablist" aria-label="编辑模式" data-tour="editor-mode" data-testid="edit-mode-tabs">
        {([{ mode: 'sound', label: '音效专注', icon: Repeat }, { mode: 'objects', label: '物件编辑', icon: Pencil }] as const).map(({ mode, label, icon: Icon }) => (
          <button key={mode} type="button" role="tab" aria-selected={props.mode === mode}
            aria-controls="editor-workspace" id={`edit-mode-${mode}`} data-testid={`edit-mode-${mode}`}
            tabIndex={props.mode === mode ? 0 : -1} onClick={() => props.onMode(mode)}
            onKeyDown={(event) => {
              if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault(); event.stopPropagation();
              const next = event.key === 'Home' ? 'sound' : event.key === 'End' ? 'objects' : mode === 'sound' ? 'objects' : 'sound';
              props.onMode(next);
              event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#edit-mode-${next}`)?.focus();
            }}>
            <Icon size={15} aria-hidden="true" />{label}
          </button>
        ))}
      </div>
      <div className="editor-file-status" data-testid="editor-file-status">
        {props.hasContent ? <div className="editor-track-identity" title={`${artistRaw} - ${titleText}${creatorName ? ` (${creatorName})` : ''}`}>
          <Disc3 size={18} aria-hidden="true" />
          <div>
            <strong>{titleText}</strong>
            <span className="editor-track-meta">
              {artistName && <span className="editor-track-artist">{artistRaw}</span>}
              {creatorName && (
                <>
                  {artistName && <span className="editor-track-sep" aria-hidden="true">·</span>}
                  <span className="editor-track-creator-label">谱师</span>
                  {creatorUrl ? (
                    <a
                      className="editor-track-creator"
                      href={creatorUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="editor-track-creator"
                      title={`在 osu! 打开 ${creatorName} 的主页`}
                      onKeyDown={(event) => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}
                    >{creatorName}</a>
                  ) : (
                    <span className="editor-track-artist" data-testid="editor-track-creator">{creatorName}</span>
                  )}
                </>
              )}
            </span>
          </div>
        </div> : <span className="editor-workspace-label">谱面编辑器</span>}
        <button ref={difficultyRef} type="button" className="editor-current-difficulty" onClick={props.onDifficulty}
          title={'切换难度（' + props.difficultyHotkey + '）：' + props.difficulty} data-testid="editor-current-difficulty"
          aria-haspopup="menu" aria-expanded={props.difficultyOpen} data-tour="editor-difficulty"
          onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}>
          <span>{props.hasContent ? props.difficulty : '选择难度'}</span><ChevronDown size={12} aria-hidden="true" />
        </button>
        {props.hasContent && !props.hideSaveStatus && <button type="button" className={`editor-save-status is-${props.save.tone}`} title={props.save.detail}
          onClick={props.onSave} disabled={props.saving} data-testid="editor-save-status" data-tour="editor-save-status"
          onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}>
          <SaveIcon size={14} aria-hidden="true" /><span>{props.save.text}</span>
        </button>}
      </div>
    </div>
  );
}
