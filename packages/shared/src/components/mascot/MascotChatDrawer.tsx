import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Send, Square } from 'lucide-react';
import type { MascotEditProposal, MascotEditRollbackToken } from '../../editor/beatmap/mascotEditTypes';
import type {
  MascotChatEntry,
  MascotDesktopQuickActionLike,
  MascotLocalBeatmapCardLike,
  MascotLocalSkinCardLike,
} from './mascotInteraction';
import { MascotRichCards, MascotRichText } from './MascotRichCards';
import type { MascotPlayableSound } from './mascotTypes';

export interface MascotChatDrawerProps {
  placement: { left: number; top: number; width: number; height: number };
  isEditor: boolean;
  entries: readonly MascotChatEntry[];
  sending: boolean;
  stageLabel: string;
  draft: string;
  onDraftChange: (next: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  playingSoundKey: string | null;
  selectedClarifyIds: string[];
  onToggleClarifyId: (id: string) => void;
  onConfirmEdit: (entryId: number, proposal: MascotEditProposal) => void;
  onCancelEdit: (entryId: number) => void;
  onRePreviewEdit?: (entryId: number, proposal: MascotEditProposal) => void;
  onCancelClarify?: (entryId: number) => void;
  onSwitchObjectsAndPreview: (entryId: number, proposal: MascotEditProposal) => void;
  onRollbackEdit: (entryId: number, token: MascotEditRollbackToken) => void;
  onSaveAfterEdit: (entryId: number, appliedProjectKey?: string) => void;
  onTogglePlaySound: (sound: MascotPlayableSound) => void;
  onAddSampleToEditor: (entryKey: string, filename: string) => void;
  onNavigateLink?: (href: string) => void;
  onOpenLocalBeatmap?: (bm: MascotLocalBeatmapCardLike) => void;
  onApplyLocalSkin?: (sk: MascotLocalSkinCardLike) => void;
  onRunQuickAction?: (kind: MascotDesktopQuickActionLike['kind']) => void;
  onJumpIssue: (timeMs: number, objectId?: string) => void;
  onSoundDragStart?: () => void;
  onSoundDragEnd?: () => void;
}

export function MascotChatDrawer({
  placement,
  isEditor,
  entries,
  sending,
  stageLabel,
  draft,
  onDraftChange,
  onSend,
  onStop,
  playingSoundKey,
  selectedClarifyIds,
  onToggleClarifyId,
  onConfirmEdit,
  onCancelEdit,
  onRePreviewEdit,
  onCancelClarify,
  onSwitchObjectsAndPreview,
  onRollbackEdit,
  onSaveAfterEdit,
  onTogglePlaySound,
  onAddSampleToEditor,
  onNavigateLink,
  onOpenLocalBeatmap,
  onApplyLocalSkin,
  onRunQuickAction,
  onJumpIssue,
  onSoundDragStart,
  onSoundDragEnd,
}: MascotChatDrawerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  const lastEntry = entries[entries.length - 1];
  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries.length, lastEntry?.editProposal, lastEntry?.editStatus, lastEntry?.editPreview, sending, stageLabel]);

  useEffect(() => {
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (!sending) return;
    const start = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => {
      window.clearInterval(timer);
      setElapsedSec(0);
    };
  }, [sending]);

  useEffect(() => {
    if (!draft && textareaRef.current) {
      textareaRef.current.style.height = '';
    }
  }, [draft]);

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(88, Math.max(26, el.scrollHeight))}px`;
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!sending && draft.trim()) {
        onSend(draft);
      }
    }
  };

  return (
    <div
      className="hsb-mascot-drawer"
      style={{
        left: `${placement.left}px`,
        top: `${placement.top}px`,
        width: `${placement.width}px`,
        height: `${placement.height}px`,
      }}
      role="dialog"
      aria-label="十云对话面板"
    >
      <div ref={scrollRef} className="hsb-mascot-drawer-body osu-scroll">
        {entries.map((entry) => (
            <div
              key={entry.id}
              className={`hsb-mascot-msg ${entry.role === 'user' ? 'is-user' : 'is-assistant'}`}
            >
              <div className="hsb-mascot-msg-bubble">
                {entry.role === 'user' ? (
                  <span>{entry.text}</span>
                ) : (
                  <MascotRichText
                    text={entry.text}
                    enableTimestamps={isEditor}
                    onNavigateLink={onNavigateLink}
                    onJumpTime={(timeMs) => {
                      const matched = entry.jumpTargets?.find((t) => Math.abs(t.timeMs - timeMs) <= 2);
                      onJumpIssue(timeMs, matched?.objectId);
                    }}
                  />
                )}
              </div>
              {entry.role === 'assistant' && (
                <div className="hsb-mascot-msg-cards">
                  <MascotRichCards
                    entryId={entry.id}
                    isEditor={isEditor}
                    sending={sending}
                    playingSoundKey={playingSoundKey}
                    selectedClarifyIds={selectedClarifyIds}
                    onToggleClarifyId={onToggleClarifyId}
                    onSendClarifyReply={(replyText) => onSend(replyText)}
                    onCancelClarify={onCancelClarify ? () => onCancelClarify(entry.id) : undefined}
                    onFocusCustomInput={() => textareaRef.current?.focus()}
                    clarification={entry.clarification}
                    editProposal={entry.editProposal}
                    editPreview={entry.editPreview}
                    editStatus={entry.editStatus}
                    rollbackToken={entry.rollbackToken}
                    editApplySummary={entry.editApplySummary}
                    editSaved={entry.editSaved}
                    appliedProjectKey={entry.appliedProjectKey}
                    onConfirmEdit={onConfirmEdit}
                    onCancelEdit={onCancelEdit}
                    onRePreviewEdit={onRePreviewEdit}
                    onSwitchObjectsAndPreview={onSwitchObjectsAndPreview}
                    onRollbackEdit={onRollbackEdit}
                    onSaveAfterEdit={onSaveAfterEdit}
                    sounds={entry.sounds}
                    onTogglePlaySound={onTogglePlaySound}
                    onSoundDragStart={onSoundDragStart}
                    onSoundDragEnd={onSoundDragEnd}
                    onAddSampleToEditor={onAddSampleToEditor}
                    onNavigateLink={onNavigateLink}
                    localBeatmaps={entry.localBeatmaps}
                    onOpenLocalBeatmap={onOpenLocalBeatmap}
                    localSkins={entry.localSkins}
                    onApplyLocalSkin={onApplyLocalSkin}
                    quickActions={entry.quickActions}
                    onRunQuickAction={onRunQuickAction}
                    jumpTargets={entry.jumpTargets}
                    onJumpIssue={onJumpIssue}
                  />
                </div>
              )}
            </div>
        ))}

        {sending && (
          <div className="hsb-mascot-msg is-assistant">
            <div className="hsb-mascot-msg-bubble is-loading">
              <span>{stageLabel || '思考中…'}</span>
              {elapsedSec >= 2 && <span className="hsb-mascot-elapsed"> ({elapsedSec}s)</span>}
            </div>
          </div>
        )}
      </div>

      <form
        className="hsb-mascot-drawer-foot"
        onSubmit={(e) => {
          e.preventDefault();
          if (!sending && draft.trim()) onSend(draft);
        }}
      >
        <div className="hsb-mascot-input-box">
          <textarea
            ref={textareaRef}
            rows={1}
            className="hsb-mascot-drawer-textarea osu-scroll"
            value={draft}
            onChange={(e) => {
              onDraftChange(e.target.value);
              adjustHeight();
            }}
            onKeyDown={handleKeyDown}
            placeholder="问点什么…"
            maxLength={500}
            disabled={sending}
          />
          {sending ? (
            <button
              type="button"
              className="hsb-mascot-stop-btn"
              title="停止生成"
              aria-label="停止生成"
              onClick={onStop}
            >
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button
              type="submit"
              className="hsb-mascot-send"
              disabled={!draft.trim()}
              aria-label="发送消息"
            >
              <Send size={13} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
