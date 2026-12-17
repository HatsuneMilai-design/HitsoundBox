import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useStore } from '@/store';
import { Slider } from '@/components/ui/slider';
import { Volume2, VolumeX, LogIn, ShieldCheck, User as UserIcon, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { UploadLibraryButton } from '@/components/UploadLibraryButton';
import { NotificationBell } from '@/components/social/NotificationBell';
import { loginUrlFor } from '@/lib/route';
import { BrandLogo } from './BrandLogo';
import { getDesktopShell } from '@/lib/desktopBridge';
import './TopBar.css';

export default function TopBar() {
  const adaptDevice = useDeviceAdaptation();
  const volume = useStore((s) => s.volume);
  const setVolume = useStore((s) => s.setVolume);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const openModQueue = useStore((s) => s.openModQueue);
  const setView = useStore((s) => s.setView);
  const user = useStore((s) => s.user);
  const logout = useStore((s) => s.logout);
  const view = useStore((s) => s.view);
  if (getDesktopShell()?.hideTopNav) return null;
  const redesigned = view === 'library' || view === 'profile' || view === 'user' || view === 'changelog' || view === 'workshop' || view === 'modqueue';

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
      </nav>

      <div className={`site-topbar-spacer ${adaptDevice ? "min-w-0 flex-1" : "flex-1"}`} />

      {/* volume（移动端只留静音按钮之外的精简空间，整组隐藏） */}
      <div className="site-topbar-volume hidden md:flex items-center gap-2 w-40" data-tour="volume">
        <button
          className="text-zinc-400 hover:text-white transition-colors"
          onClick={() => setVolume(volume === 0 ? 0.5 : 0)}
          aria-label="静音"
        >
          {volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
        <Slider
          value={[volume * 100]}
          max={100}
          step={1}
          onValueChange={([v]) => setVolume(v / 100)}
          className="flex-1 **:data-[slot=slider-range]:bg-[#FF66AB] **:data-[slot=slider-thumb]:border-[#FF66AB]"
        />
      </div>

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
        <button
          onClick={() => {
            window.location.href = loginUrlFor(window.location.pathname + window.location.search); // 登录后回到当前页面
          }}
          title="使用 osu! 账号登录（若后端未配置 OAuth 会显示错误说明）"
          aria-label="使用 osu! 登录"
          className={adaptDevice ? "flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#FF66AB] px-3 py-1.5 text-xs font-semibold text-[var(--hsb-on-accent,#2a0f1f)] transition-colors shadow-[0_0_12px_#FF66AB44] hover:bg-[#ff7fb8] sm:min-h-0" : "flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#FF66AB] hover:bg-[#ff7fb8] text-[var(--hsb-on-accent,#2a0f1f)] transition-colors shadow-[0_0_12px_#FF66AB44]"}
        >
          <LogIn size={14} />
          {adaptDevice ? <><span className="sm:hidden">登录</span><span className="hidden sm:inline">使用 osu! 登录</span></> : '使用 osu! 登录'}
        </button>
      )}
      </div>
    </header>
  );
}
