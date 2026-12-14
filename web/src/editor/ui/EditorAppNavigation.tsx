import { useState } from 'react';
import { BookOpen, ChevronDown, House, MonitorDown, Settings, SlidersHorizontal, Sparkles, ArrowUpRight } from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../components/ui/dropdown-menu';

export type EditorNavDestination = 'home' | 'workshop' | 'modqueue' | 'changelog' | 'download';

const DESTINATIONS: ReadonlyArray<{
  view: EditorNavDestination;
  label: string;
  description: string;
  icon: typeof House;
}> = [
  { view: 'home', label: '首页', description: '返回首页与玩家推荐', icon: House },
  { view: 'workshop', label: '音效工坊', description: '制作、混合与导出音效', icon: SlidersHorizontal },
  { view: 'modqueue', label: '活动', description: '活动动态、谱面审核与投稿队列', icon: Sparkles },
  { view: 'changelog', label: '更新日志', description: '查看最新功能与改进', icon: BookOpen },
  { view: 'download', label: '客户端', description: '下载 Windows 桌面客户端', icon: MonitorDown },
];

/** Navigation intent goes through the store's existing leave guard. */
export function EditorAppNavigation({
  onNavigate,
  onOpenSettings,
}: {
  onNavigate: (destination: EditorNavDestination) => void;
  onOpenSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
    <DropdownMenuTrigger asChild>
      <button type="button" className="editor-app-trigger" aria-label="站内导航：编辑器"
        title="前往首页、音效工坊、活动、更新日志、客户端或网页端设置" data-testid="editor-app-navigation" data-tour="editor-navigation"
        onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}>
        <BrandLogo wordmarkClassName="editor-app-wordmark" />
        <span className="editor-app-compact-label">导航</span><ChevronDown size={12} aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="editor-app-menu" align="start" sideOffset={8} collisionPadding={8}
      aria-label="站内导航" data-testid="editor-app-menu" data-editor-modal={open ? 'true' : undefined}
      onKeyDown={event => event.stopPropagation()}>
      <div className="editor-app-menu-heading"><span>工作空间</span><span>当前 · 编辑器</span></div>
      {DESTINATIONS.map(({ view, label, description, icon: Icon }) =>
        <DropdownMenuItem key={view} className="editor-app-destination" data-testid={`editor-go-${view}`}
          onSelect={() => onNavigate(view)}>
          <Icon size={18} aria-hidden="true" /><span><strong>{label}</strong><small>{description}</small></span>
          <ArrowUpRight size={14} aria-hidden="true" />
        </DropdownMenuItem>)}
      {onOpenSettings && <>
        <DropdownMenuSeparator className="my-1 bg-[#28243c]" />
        <DropdownMenuItem className="editor-app-destination" data-testid="editor-open-web-settings"
          onSelect={() => onOpenSettings()}>
          <Settings size={18} aria-hidden="true" /><span><strong>网页端设置</strong></span>
          <ArrowUpRight size={14} aria-hidden="true" />
        </DropdownMenuItem>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
