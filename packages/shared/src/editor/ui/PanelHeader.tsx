import type { PointerEvent } from 'react';
import { AudioLines, Clock, GripVertical, Library, ListMusic, MessageSquare, SlidersHorizontal, X } from 'lucide-react';
import { PANEL_TITLES, type PanelId } from '../layout/panelLayout';

const ICONS = { sounds: Library, hitsound: SlidersHorizontal, samples: AudioLines, timing: Clock, queue: ListMusic, review: MessageSquare };

export function PanelHeader(props: { id: PanelId; onPointerDown: (event: PointerEvent) => void; onClose: () => void }) {
  const Icon = ICONS[props.id];
  const title = PANEL_TITLES[props.id];
  return (
    <div className="editor-panel-header" onPointerDown={props.onPointerDown}
      title="拖动：移动 / 拖出成浮窗；拖到左右边缘停靠" data-testid={`panel-header-${props.id}`}>
      <Icon size={15} className="editor-panel-icon" aria-hidden="true" />
      <span>{title}</span><GripVertical size={13} className="editor-panel-grip" aria-hidden="true" />
      <button type="button" title="关闭（可从「视图」菜单重新打开）" aria-label={`关闭${title}`}
        data-testid={`panel-close-${props.id}`} onClick={props.onClose}
        onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
