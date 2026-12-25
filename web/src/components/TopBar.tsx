import { useState } from 'react';
import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useStore } from '@/store';
import { ExternalLink, History, LogIn, LogOut, Monitor, Settings, ShieldCheck, User as UserIcon } from 'lucide-react';
import { toast } from 'sonner';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { UploadLibraryButton } from '@/components/UploadLibraryButton';
import { NotificationBell } from '@/components/social/NotificationBell';
import { WebSettingsDialog } from '@/components/WebSettingsDialog';
import { loginUrlFor } from '@/lib/route';
import guestAvatarUrl from '@/assets/guest-avatar.webp';
import { BrandLogo } from './BrandLogo';
import './TopBar.css';

const GITHUB_REPO_URL = 'https://github.com/HatsuneMilai-design/HitsoundBox';

export default function TopBar() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const adaptDevice = useDeviceAdaptation();
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const openModQueue = useStore((s) => s.openModQueue);
  const setView = useStore((s) => s.setView);
  const user = useStore((s) => s.user);
  const logout = useStore((s) => s.logout);
  const view = useStore((s) => s.view);
  const redesigned = view === 'library' || view === 'profile' || view === 'user' || view === 'changelog' || view === 'workshop' || view === 'modqueue' || view === 'download' || view === 'licenses' || view === 'admin';

  const navBtn = adaptDevice
    ? 'min-h-10 whitespace-nowrap px-2 py-1.5 text-xs font-medium rounded-md text-zinc-400 hover:text-white hover:bg-[#28243c] transition-colors sm:min-h-0 sm:px-3'
    : 'px-3 py-1.5 text-xs font-medium rounded-md text-zinc-400 hover:text-white hover:bg-[#28243c] transition-colors';

  return (
    <header className={`shrink-0 border-b border-[#28243c] bg-[#181628]/90 backdrop-blur-xs${redesigned ? ' site-topbar' : ''}`}>
      <div className={`site-topbar-inner ${adaptDevice ? "mx-auto flex h-14 w-full max-w-6xl items-center gap-1 px-2 sm:gap-3 sm:px-4" : "mx-auto flex h-14 w-full max-w-6xl items-center gap-2 px-2 sm:gap-3 sm:px-4"}`}>
      {/* logo */}
      <div className={`site-topbar-brand ${adaptDevice ? "flex shrink-0 items-center gap-2.5 select-none" : "flex items-center gap-2.5 select-none"}`} role="img" aria-label="HitsoundBox" title="HitsoundBox">
        <BrandLogo />
      </div>

      {/* nav */}
      <nav className={adaptDevice ? "flex shrink-0 items-center gap-1 sm:ml-4" : "flex items-center gap-1 ml-1 sm:ml-4"}>
        <button className={navBtn} aria-current={view === 'library' ? 'page' : undefined} onClick={() => navigateLibrary('official')}>
          首页
        </button>
        <button className={navBtn} onClick={() => setView('editor')}>
          编辑器
        </button>
        <button className={`${navBtn} site-topbar-workshop`} aria-label="音效工坊" aria-current={view === 'workshop' ? 'page' : undefined} onClick={() => setView('workshop')} data-testid="nav-workshop">
          <span className="site-topbar-workshop-full">音效</span>工坊
        </button>
        <button className={navBtn} aria-label="活动" aria-current={view === 'modqueue' ? 'page' : undefined} onClick={() => openModQueue(null, 'events')} data-testid="nav-modqueue">
          活动
        </button>
        <button className={`${navBtn} site-topbar-changelog`} aria-label="更新日志" aria-current={view === 'changelog' ? 'page' : undefined} onClick={() => setView('changelog')} data-testid="nav-changelog">
          <span className="site-topbar-changelog-full">更新日志</span><span className="site-topbar-changelog-short">日志</span>
        </button>
        <button className={`${navBtn} site-topbar-download`} aria-label="桌面客户端" aria-current={view === 'download' ? 'page' : undefined} onClick={() => setView('download')} data-testid="nav-download">
          客户端
        </button>
        <a
          href={GITHUB_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={`${navBtn} site-topbar-github inline-flex items-center justify-center`}
          aria-label="GitHub 仓库"
          title="GitHub 开源仓库"
          data-testid="nav-github"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
          </svg>
        </a>
      </nav>

      <div className={`site-topbar-spacer ${adaptDevice ? "min-w-0 flex-1" : "flex-1"}`} />

      {/* community upload */}
      <div className={`site-topbar-upload ${adaptDevice ? "shrink-0" : "hidden sm:block"}`} data-tour="upload-library">
        <UploadLibraryButton compact={adaptDevice} />
      </div>

      {/* notification bell (H2-3) */}
      <NotificationBell />

      {/* user area */}
      {user ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              data-tour="user-avatar"
              aria-label={`打开 ${user.username} 的账号菜单`}
              className="site-topbar-account flex shrink-0 items-center gap-2 rounded-full pl-0.5 pr-2 py-0.5 hover:bg-[#28243c] transition-colors"
            >
              <Avatar className="h-8 w-8 border border-[#28243c]">
                <AvatarImage src={user.avatar || undefined} alt={user.username} />
                <AvatarFallback className="bg-[#28243c] text-xs text-white">
                  {user.username.slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span className="hidden sm:block max-w-28 truncate text-xs font-medium text-zinc-200">{user.username}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 border-[#28243c] bg-[#181628] text-zinc-200">
            <DropdownMenuItem className="cursor-pointer focus:bg-[#28243c]" onClick={() => setView('profile')}>
              <UserIcon className="h-3.5 w-3.5" />
              个人主页
            </DropdownMenuItem>
            <DropdownMenuItem className="cursor-pointer focus:bg-[#28243c]" onClick={() => setSettingsOpen(true)} data-testid="topbar-web-settings">
              <Settings className="h-3.5 w-3.5" />
              设置
            </DropdownMenuItem>
            <DropdownMenuItem className="site-topbar-mobile-more-item cursor-pointer focus:bg-[#28243c]" onClick={() => setView('changelog')}>
              <History className="h-3.5 w-3.5" />
              更新日志
            </DropdownMenuItem>
            <DropdownMenuItem className="site-topbar-mobile-more-item cursor-pointer focus:bg-[#28243c]" onClick={() => setView('download')}>
              <Monitor className="h-3.5 w-3.5" />
              桌面客户端
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="site-topbar-mobile-more-item cursor-pointer focus:bg-[#28243c]">
              <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-3.5 w-3.5" />
                GitHub 开源仓库
              </a>
            </DropdownMenuItem>
            {/* Phase I1: admin entry */}
            {(user.role === 'admin' || user.role === 'superadmin') && (
              <DropdownMenuItem className="cursor-pointer focus:bg-[#28243c]" onClick={() => setView('admin')}>
                <ShieldCheck className="h-3.5 w-3.5 text-[#FF66AB]" />
                管理后台
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              className="cursor-pointer text-red-400 focus:bg-[#28243c] focus:text-red-300"
              onClick={() => {
                void logout()
                  .then(() => toast.success('已退出登录'))
                  .catch((err: unknown) =>
                    toast.error(err instanceof Error ? err.message : '退出登录失败，请重试'),
                  );
              }}
            >
              <LogOut className="h-3.5 w-3.5" />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="topbar-guest-avatar"
              aria-label="打开游客菜单"
              title="游客菜单（登录与设置）"
              className="site-topbar-account flex shrink-0 items-center gap-2 rounded-full pl-0.5 pr-2 py-0.5 hover:bg-[#28243c] transition-colors cursor-pointer"
            >
              <Avatar className="h-8 w-8 border border-[#28243c] bg-[#28243c]">
                <AvatarImage src={guestAvatarUrl} alt="游客" className="site-topbar-guest-avatar-img" />
                <AvatarFallback className="bg-[#28243c] text-xs text-white">游</AvatarFallback>
              </Avatar>
              <span className="hidden sm:block max-w-28 truncate text-xs font-medium text-zinc-200">游客</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 border-[#28243c] bg-[#181628] text-zinc-200">
            <DropdownMenuItem
              className="cursor-pointer focus:bg-[#28243c]"
              data-testid="topbar-guest-login"
              onClick={() => {
                window.location.href = loginUrlFor(window.location.pathname + window.location.search); // 登录后回到当前页面
              }}
            >
              <LogIn className="h-3.5 w-3.5 text-[#FF66AB]" />
              使用 osu! 登录
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer focus:bg-[#28243c]"
              data-testid="topbar-web-settings"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings className="h-3.5 w-3.5" />
              设置
            </DropdownMenuItem>
            <DropdownMenuItem className="site-topbar-mobile-more-item cursor-pointer focus:bg-[#28243c]" onClick={() => setView('changelog')}>
              <History className="h-3.5 w-3.5" />
              更新日志
            </DropdownMenuItem>
            <DropdownMenuItem className="site-topbar-mobile-more-item cursor-pointer focus:bg-[#28243c]" onClick={() => setView('download')}>
              <Monitor className="h-3.5 w-3.5" />
              桌面客户端
            </DropdownMenuItem>
            <DropdownMenuItem asChild className="site-topbar-mobile-more-item cursor-pointer focus:bg-[#28243c]">
              <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-3.5 w-3.5" />
                GitHub 开源仓库
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      </div>
      <WebSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </header>
  );
}
