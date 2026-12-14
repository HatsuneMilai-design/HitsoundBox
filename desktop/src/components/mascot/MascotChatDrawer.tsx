import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Minimize2, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import type { MascotEditProposal, MascotEditRollbackToken } from '@/editor/beatmap/mascotEditTypes';
import type { MascotPlayableSound } from '@/lib/api';
import {
  type MascotChatEntry,
  type MascotDesktopQuickActionLike,
  type MascotLocalBeatmapCardLike,
  type MascotLocalSkinCardLike,
  type MascotQuickChip,
} from './mascotInteraction';
import { MascotRichCards, MascotRichText } from './MascotRichCards';

export interface MascotChatDrawerProps {
  placement: { left: number; top: number; width: number; height: number };
  isEditor: boolean;
  shareEditorContext: boolean;
  onToggleShareEditorContext: () => void;
  entries: readonly MascotChatEntry[];
  sending: boolean;
  stageLabel: string;
  draft: string;
  onDraftChange: (next: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onClearHistory: () => void;
  onCollapseToBubble: () => void;
  onClose: () => void;
  quickChips: readonly MascotQuickChip[];
  onRunChip: (chip: MascotQuickChip) => void;
  playingSoundKey: string | null;
  selectedClarifyIds: string[];
  onToggleClarifyId: (id: string) => void;
  onConfirmEdit: (entryId: number, proposal: MascotEditProposal) => void;
  onCancelEdit: (entryId: number) => void;
  onSwitchObjectsAndPreview: (entryId: number, proposal: MascotEditProposal) => void;
  onRollbackEdit: (entryId: number, token: MascotEditRollbackToken) => void;
  onSaveAfterEdit: (entryId: number, appliedProjectKey?: string) => void;
  onTogglePlaySound: (sound: MascotPlayableSound) => void;
  onAddSampleToEditor: (entryKey: string, filename: string) => void;
  onOpenLocalBeatmap?: (bm: MascotLocalBeatmapCardLike) => void;
  onApplyLocalSkin?: (sk: MascotLocalSkinCardLike) => void;
  onRunQuickAction?: (kind: MascotDesktopQuickActionLike['kind']) => void;
  onJumpIssue: (timeMs: number, objectId?: string) => void;
}

export function MascotChatDrawer({
  placement,
  isEditor,
  shareEditorContext,
  onToggleShareEditorContext,
  entries,
  sending,
  stageLabel,
  draft,
  onDraftChange,
  onSend,
  onStop,
  onClearHistory,
  onCollapseToBubble,
  onClose,
  quickChips,
  onRunChip,
  playingSoundKey,
  selectedClarifyIds,
  onToggleClarifyId,
  onConfirmEdit,
  onCancelEdit,
  onSwitchObjectsAndPreview,
  onRollbackEdit,
  onSaveAfterEdit,
  onTogglePlaySound,
  onAddSampleToEditor,
  onOpenLocalBeatmap,
  onApplyLocalSkin,
  onRunQuickAction,
  onJumpIssue,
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

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(88, Math.max(34, el.scrollHeight))}px`;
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
      <div className="hsb-mascot-drawer-head">
        <div className="hsb-mascot-drawer-title">
          <Sparkles size={13} className="hsb-mascot-drawer-spark" />
          <span>十云</span>
          {isEditor && (
            <button
              type="button"
              className={`hsb-mascot-ctx-pill${shareEditorContext ? ' is-on' : ''}`}
              title={shareEditorContext ? '当前会自动附带谱面信息，点击关闭' : '当前不附带谱面信息，点击开启'}
              onClick={onToggleShareEditorContext}
            >
              {shareEditorContext ? '谱面上下文：已附带' : '谱面上下文：已关闭'}
            </button>
          )}
        </div>
        <div className="hsb-mascot-drawer-tools">
          {entries.length > 0 && (
            <button
              type="button"
              className="hsb-mascot-icon-btn"
              title="清空对话记忆"
              aria-label="清空对话记忆"
              onClick={onClearHistory}
            >
              <Trash2 size={13} />
            </button>
          )}
          <button
            type="button"
            className="hsb-mascot-icon-btn"
            title="切回气泡模式"
            aria-label="切回气泡模式"
            onClick={onCollapseToBubble}
          >
            <Minimize2 size={13} />
          </button>
          <button
            type="button"
            className="hsb-mascot-icon-btn"
            title="关闭对话面板 (Esc)"
            aria-label="关闭对话面板"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="hsb-mascot-drawer-body osu-scroll">
        {entries.length === 0 && !sending ? (
          <div className="hsb-mascot-drawer-empty">
            <div className="hsb-mascot-drawer-empty-title">有事直接问，别客气。</div>
            <div className="hsb-mascot-drawer-empty-sub">支持搜音效、查 RC 审图规则、跳转时间点或改图预览。</div>
          </div>
        ) : (
          entries.map((entry) => (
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
                    onSwitchObjectsAndPreview={onSwitchObjectsAndPreview}
                    onRollbackEdit={onRollbackEdit}
                    onSaveAfterEdit={onSaveAfterEdit}
                    sounds={entry.sounds}
                    onTogglePlaySound={onTogglePlaySound}
                    onAddSampleToEditor={onAddSampleToEditor}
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
          ))
        )}

        {sending && (
          <div className="hsb-mascot-msg is-assistant">
            <div className="hsb-mascot-msg-bubble is-loading">
              <span>{stageLabel || '思考中…'}</span>
              {elapsedSec >= 2 && <span className="hsb-mascot-elapsed"> ({elapsedSec}s)</span>}
            </div>
          </div>
        )}
      </div>

      {quickChips.length > 0 && (
        <div className="hsb-mascot-chips-bar osu-scroll" aria-label="场景快捷指令">
          {quickChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className="hsb-mascot-chip"
              disabled={sending && chip.kind === 'send'}
              onClick={() => onRunChip(chip)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}

      <form
        className="hsb-mascot-drawer-foot"
        onSubmit={(e) => {
          e.preventDefault();
          if (!sending && draft.trim()) onSend(draft);
        }}
      >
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
          placeholder="问「十云」点什么… (Enter 发送，Shift+Enter 换行)"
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
            <Square size={12} fill="currentColor" />
          </button>
        ) : (
          <button
            type="submit"
            className="hsb-mascot-send"
            disabled={!draft.trim()}
            aria-label="发送消息"
          >
            <Send size={14} />
          </button>
        )}
      </form>
    </div>
  );
}
