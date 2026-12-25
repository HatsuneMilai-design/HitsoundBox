import {
  Check,
  Disc3,
  FolderOpen,
  GripVertical,
  MapPin,
  Palette,
  Play,
  Plus,
  RotateCcw,
  Save,
  Square,
  Undo2,
  Wrench,
} from 'lucide-react';
import { SOUND_ENTRY_DRAG_TYPE, encodeSoundEntryDrag } from '../../lib/soundEntryDrag';
import type {
  MascotClarificationRequest,
  MascotEditPreview,
  MascotEditProposal,
  MascotEditRollbackToken,
} from '../../editor/beatmap/mascotEditTypes';
import {
  formatClarificationReply,
  type MascotBubbleJumpTarget,
  type MascotDesktopQuickActionLike,
  type MascotLocalBeatmapCardLike,
  type MascotLocalSkinCardLike,
} from './mascotInteraction';
import { parseMascotSegments } from './mascotLinkParser';
import type { MascotPlayableSound } from './mascotTypes';

export function MascotRichText({
  text,
  enableTimestamps = false,
  onJumpTime,
  onNavigateLink,
}: {
  text: string;
  enableTimestamps?: boolean;
  onJumpTime?: (timeMs: number) => void;
  onNavigateLink?: (href: string) => void;
}) {
  const segments = parseMascotSegments(text, { enableTimestamps });
  return (
    <>
      {segments.map((seg, i) => {
        if (seg.type === 'text') return <span key={i}>{seg.text}</span>;
        if (seg.type === 'timestamp') {
          return (
            <button
              key={i}
              type="button"
              className="hsb-mascot-ts-link"
              title={`跳到 ${seg.label}`}
              onClick={() => onJumpTime?.(seg.timeMs)}
            >
              {seg.label}
            </button>
          );
        }
        if (seg.external) {
          return (
            <a
              key={i}
              href={seg.href}
              target="_blank"
              rel="noopener noreferrer"
              className="hsb-mascot-link"
            >
              {seg.label}
            </a>
          );
        }
        return (
          <a
            key={i}
            href={seg.href}
            className="hsb-mascot-link"
            onClick={(e) => {
              e.preventDefault();
              onNavigateLink?.(seg.href);
            }}
          >
            {seg.label}
          </a>
        );
      })}
    </>
  );
}

export interface MascotRichCardsProps {
  entryId: number;
  isEditor: boolean;
  sending: boolean;
  playingSoundKey: string | null;
  selectedClarifyIds: string[];
  onToggleClarifyId: (id: string) => void;
  onSendClarifyReply: (replyText: string) => void;
  onCancelClarify?: () => void;
  onFocusCustomInput: () => void;
  clarification?: MascotClarificationRequest;
  editProposal?: MascotEditProposal;
  editPreview?: MascotEditPreview | null;
  editStatus?: 'pending' | 'applying' | 'applied' | 'rolled_back';
  rollbackToken?: MascotEditRollbackToken;
  editApplySummary?: string;
  editSaved?: boolean;
  appliedProjectKey?: string;
  onConfirmEdit: (entryId: number, proposal: MascotEditProposal) => void;
  onCancelEdit: (entryId: number) => void;
  onRePreviewEdit?: (entryId: number, proposal: MascotEditProposal) => void;
  onSwitchObjectsAndPreview: (entryId: number, proposal: MascotEditProposal) => void;
  onRollbackEdit: (entryId: number, token: MascotEditRollbackToken) => void;
  onSaveAfterEdit: (entryId: number, appliedProjectKey?: string) => void;
  sounds?: MascotPlayableSound[];
  onTogglePlaySound: (sound: MascotPlayableSound) => void;
  onSoundDragStart?: () => void;
  onSoundDragEnd?: () => void;
  onAddSampleToEditor: (entryKey: string, filename: string) => void;
  onNavigateLink?: (href: string) => void;
  localBeatmaps?: MascotLocalBeatmapCardLike[];
  onOpenLocalBeatmap?: (bm: MascotLocalBeatmapCardLike) => void;
  localSkins?: MascotLocalSkinCardLike[];
  onApplyLocalSkin?: (sk: MascotLocalSkinCardLike) => void;
  quickActions?: MascotDesktopQuickActionLike[];
  onRunQuickAction?: (kind: MascotDesktopQuickActionLike['kind']) => void;
  jumpTargets?: MascotBubbleJumpTarget[];
  onJumpIssue: (timeMs: number, objectId?: string) => void;
}

export function MascotRichCards({
  entryId,
  isEditor,
  sending,
  playingSoundKey,
  selectedClarifyIds,
  onToggleClarifyId,
  onSendClarifyReply,
  onCancelClarify,
  onFocusCustomInput,
  clarification,
  editProposal,
  editPreview,
  editStatus,
  rollbackToken,
  editApplySummary,
  editSaved,
  appliedProjectKey,
  onConfirmEdit,
  onCancelEdit,
  onRePreviewEdit,
  onSwitchObjectsAndPreview,
  onRollbackEdit,
  onSaveAfterEdit,
  sounds,
  onTogglePlaySound,
  onSoundDragStart,
  onSoundDragEnd,
  onAddSampleToEditor,
  onNavigateLink,
  localBeatmaps,
  onOpenLocalBeatmap,
  localSkins,
  onApplyLocalSkin,
  quickActions,
  onRunQuickAction,
  jumpTargets,
  onJumpIssue,
}: MascotRichCardsProps) {
  return (
    <>
      {clarification && (
        <div className="hsb-mascot-clarify-card" aria-label="十云改图追问选项">
          <div className="hsb-mascot-edit-head">
            <span className="hsb-mascot-edit-title">{clarification.question}</span>
            {onCancelClarify && (
              <button
                type="button"
                className="hsb-mascot-edit-cancel-link"
                onClick={onCancelClarify}
              >
                取消
              </button>
            )}
          </div>
          {clarification.contextHint && (
            <div className="hsb-mascot-edit-hint">{clarification.contextHint}</div>
          )}
          <div className="hsb-mascot-clarify-options">
            {clarification.options.map((opt) => {
              const isMulti = Boolean(clarification.multiSelect);
              const checked = isMulti && selectedClarifyIds.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={sending}
                  className={`hsb-mascot-clarify-btn${opt.recommended ? ' is-recommended' : ''}${checked ? ' is-selected' : ''}`}
                  onClick={() => {
                    if (isMulti) {
                      onToggleClarifyId(opt.id);
                    } else {
                      const reply = formatClarificationReply(clarification, [opt.id]);
                      if (reply) onSendClarifyReply(reply);
                    }
                  }}
                >
                  <div className="hsb-mascot-clarify-top">
                    <span className="hsb-mascot-clarify-label">{opt.label}</span>
                    {opt.recommended && <span className="hsb-mascot-rec-pill">推荐</span>}
                  </div>
                  {opt.detail && <div className="hsb-mascot-clarify-detail">{opt.detail}</div>}
                </button>
              );
            })}
          </div>
          {clarification.multiSelect && (
            <button
              type="button"
              className="hsb-mascot-edit-primary"
              disabled={sending || selectedClarifyIds.length === 0}
              onClick={() => {
                const reply = formatClarificationReply(clarification, selectedClarifyIds);
                if (reply) onSendClarifyReply(reply);
              }}
            >
              <Check size={12} />
              <span>确认已选（{selectedClarifyIds.length}）</span>
            </button>
          )}
          {clarification.allowCustomInput !== false && (
            <button
              type="button"
              className="hsb-mascot-clarify-custom"
              onClick={onFocusCustomInput}
            >
              也可点这里在输入框自由补充要求…
            </button>
          )}
        </div>
      )}

      {editProposal && (
        <div className="hsb-mascot-edit-card" aria-label="十云谱面修改方案">
          <div className="hsb-mascot-edit-head">
            <span className="hsb-mascot-edit-title">{editProposal.title}</span>
            {editStatus === 'applied' && (
              <span className="hsb-mascot-edit-badge is-done">已应用</span>
            )}
            {editStatus === 'rolled_back' && (
              <span className="hsb-mascot-edit-badge">已撤销</span>
            )}
          </div>

          {editStatus === 'applied' || editStatus === 'rolled_back' ? (
            <div className="hsb-mascot-edit-result">{editApplySummary}</div>
          ) : (
            <>
              <ul className="hsb-mascot-edit-summary">
                {(editPreview && editPreview.affectedDifficulties.length > 0
                  ? editPreview.affectedDifficulties.map(
                      (d) => `「${d.version}」${d.isRaw ? '(原文安全同步) ' : ''}${d.changes.join('、')}`,
                    )
                  : editProposal.summary
                ).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
              {editPreview && editPreview.warnings.length > 0 && (
                <div className="hsb-mascot-edit-warn">{editPreview.warnings.join('；')}</div>
              )}
              {editPreview?.blockedReason ? (
                <div className="hsb-mascot-edit-blocked">
                  <span>{editPreview.blockedMessage}</span>
                  {editPreview.blockedReason === 'sound_mode_locked' && (
                    <button
                      type="button"
                      className="hsb-mascot-edit-switch"
                      onClick={() => onSwitchObjectsAndPreview(entryId, editProposal)}
                    >
                      <Wrench size={11} />
                      <span>切到物件编辑模式</span>
                    </button>
                  )}
                </div>
              ) : !editPreview && editStatus === 'pending' ? (
                <div className="hsb-mascot-edit-blocked">
                  <span>预览授权已失效或已被较新方案取代，请重新预览后再确认应用。</span>
                  {onRePreviewEdit && (
                    <button
                      type="button"
                      className="hsb-mascot-edit-switch"
                      data-testid="mascot-repreview-edit"
                      onClick={() => onRePreviewEdit(entryId, editProposal)}
                    >
                      <RotateCcw size={11} />
                      <span>重新预览</span>
                    </button>
                  )}
                </div>
              ) : null}
            </>
          )}

          <div className="hsb-mascot-edit-actions">
            {editStatus === 'applied' ? (
              <>
                {rollbackToken && (
                  <button
                    type="button"
                    className="hsb-mascot-edit-secondary"
                    onClick={() => onRollbackEdit(entryId, rollbackToken)}
                  >
                    <Undo2 size={12} />
                    <span>撤销本次修改</span>
                  </button>
                )}
                <button
                  type="button"
                  className="hsb-mascot-edit-primary"
                  disabled={editSaved}
                  onClick={() => onSaveAfterEdit(entryId, appliedProjectKey)}
                >
                  <Save size={12} />
                  <span>{editSaved ? '已保存' : '立即保存'}</span>
                </button>
              </>
            ) : editStatus === 'rolled_back' ? null : (
              <>
                <button
                  type="button"
                  className="hsb-mascot-edit-primary"
                  disabled={editStatus === 'applying' || !editPreview?.canApply}
                  onClick={() => onConfirmEdit(entryId, editProposal)}
                >
                  <Check size={12} />
                  <span>{editStatus === 'applying' ? '应用中…' : '确认应用'}</span>
                </button>
                {editPreview?.focusTimeMs !== null && editPreview?.focusTimeMs !== undefined && (
                  <button
                    type="button"
                    className="hsb-mascot-edit-secondary"
                    onClick={() => onJumpIssue(editPreview.focusTimeMs!)}
                  >
                    <MapPin size={11} />
                    <span>跳到位置</span>
                  </button>
                )}
                <button
                  type="button"
                  className="hsb-mascot-edit-secondary"
                  disabled={editStatus === 'applying'}
                  onClick={() => onCancelEdit(entryId)}
                >
                  取消
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {sounds && sounds.length > 0 && (
        <div
          className="hsb-mascot-sound-list"
          aria-label={isEditor ? '可试听并拖入编辑器的音效' : '可试听音效'}
        >
          {sounds.map((sound) => {
            const isPlaying = playingSoundKey === sound.entryKey;
            return (
              <div
                key={sound.entryKey}
                className={`hsb-mascot-sound-item${isEditor ? ' is-draggable' : ''}`}
                draggable={isEditor}
                title={
                  isEditor
                    ? `拖入编辑区或点＋加入谱面音效组 · ${sound.libraryName}`
                    : `${sound.filename} · ${sound.libraryName}`
                }
                onDragStart={
                  isEditor
                    ? (e) => {
                        onSoundDragStart?.();
                        e.dataTransfer.setData(
                          SOUND_ENTRY_DRAG_TYPE,
                          encodeSoundEntryDrag({ entryKey: sound.entryKey, name: sound.filename }),
                        );
                        e.dataTransfer.setData('text/plain', sound.filename);
                        e.dataTransfer.effectAllowed = 'copy';
                      }
                    : undefined
                }
                onDragEnd={isEditor ? onSoundDragEnd : undefined}
              >
                {isEditor && (
                  <span className="hsb-mascot-sound-drag" aria-hidden="true">
                    <GripVertical size={12} />
                  </span>
                )}
                <button
                  type="button"
                  className={`hsb-mascot-sound-play${isPlaying ? ' is-playing' : ''}`}
                  title={isPlaying ? '停止试听' : '试听'}
                  aria-label={isPlaying ? `停止 ${sound.filename}` : `试听 ${sound.filename}`}
                  draggable={false}
                  onDragStart={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePlaySound(sound);
                  }}
                >
                  {isPlaying ? <Square size={10} fill="currentColor" /> : <Play size={11} fill="currentColor" />}
                </button>
                <div className="hsb-mascot-sound-meta">
                  {isEditor ? (
                    <span className="hsb-mascot-sound-name">{sound.filename}</span>
                  ) : (
                    <button
                      type="button"
                      className="hsb-mascot-sound-name is-link"
                      title={`打开 ${sound.libraryName}`}
                      onClick={() => onNavigateLink?.(sound.url)}
                    >
                      {sound.filename}
                    </button>
                  )}
                  <span className="hsb-mascot-sound-sub">
                    {sound.libraryName} · {sound.format.toUpperCase()}
                  </span>
                </div>
                {isEditor && (
                  <button
                    type="button"
                    className="hsb-mascot-sound-add"
                    title="加入谱面音效组"
                    aria-label={`加入谱面音效组 ${sound.filename}`}
                    draggable={false}
                    onDragStart={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddSampleToEditor(sound.entryKey, sound.filename);
                    }}
                  >
                    <Plus size={13} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {localBeatmaps && localBeatmaps.length > 0 && onOpenLocalBeatmap && (
        <div className="hsb-mascot-desktop-list" aria-label="本机 Songs 谱面快捷打开">
          {localBeatmaps.map((bm) => (
            <button
              key={bm.path}
              type="button"
              className="hsb-mascot-desktop-card"
              onClick={() => onOpenLocalBeatmap(bm)}
            >
              <Disc3 size={14} className="hsb-mascot-desktop-card-icon" />
              <div className="hsb-mascot-sound-meta">
                <span className="hsb-mascot-sound-name">
                  {bm.title} [{bm.version}]
                </span>
                <span className="hsb-mascot-sound-sub">
                  {bm.artist || '未知曲师'} · 谱师 {bm.creator || '—'}
                  {bm.stars !== null ? ` · ${bm.stars.toFixed(2)}★` : ''}
                  {bm.bpm > 0 ? ` · ${bm.bpm} BPM` : ''}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {localSkins && localSkins.length > 0 && onApplyLocalSkin && (
        <div className="hsb-mascot-desktop-list" aria-label="本机 osu! 皮肤列表">
          {localSkins.map((sk) => (
            <button
              key={sk.key}
              type="button"
              className="hsb-mascot-desktop-card"
              onClick={() => onApplyLocalSkin(sk)}
            >
              <Palette size={14} className="hsb-mascot-desktop-card-icon" />
              <div className="hsb-mascot-sound-meta">
                <span className="hsb-mascot-sound-name">{sk.name}</span>
                <span className="hsb-mascot-sound-sub">
                  {sk.author || '本地皮肤'}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {quickActions && quickActions.length > 0 && onRunQuickAction && (
        <div className="hsb-mascot-action-row">
          {quickActions.map((act) => (
            <button
              key={act.id}
              type="button"
              className="hsb-mascot-jump-btn"
              onClick={() => onRunQuickAction(act.kind)}
            >
              <FolderOpen size={11} />
              <span>{act.label}</span>
            </button>
          ))}
        </div>
      )}

      {jumpTargets && jumpTargets.length > 0 && (
        <div className="hsb-mascot-jump-row">
          {jumpTargets.map((target) => (
            <button
              key={`${target.timeMs}:${target.objectId ?? ''}`}
              type="button"
              className="hsb-mascot-jump-btn"
              onClick={() => onJumpIssue(target.timeMs, target.objectId)}
            >
              <MapPin size={11} />
              <span>{target.label}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
