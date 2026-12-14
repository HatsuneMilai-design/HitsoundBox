import { useState } from 'react';
import { LogIn, LogOut, Settings, ShieldCheck, User as UserIcon } from 'lucide-react';
import { toast } from 'sonner';
import guestAvatarUrl from '@/assets/guest-avatar.webp';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { requestLeave } from '@/lib/leaveGuard';
import { loginUrlFor } from '@/lib/route';
import { useStore } from '@/store';

export function EditorAccountMenu({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const user = useStore((s) => s.user);
  const logout = useStore((s) => s.logout);
  const setView = useStore((s) => s.setView);

  const navigateWithGuard = (fn: () => void) => {
    requestLeave(fn);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="editor-account-trigger"
          data-testid={user ? 'editor-account-avatar' : 'editor-guest-avatar'}
          aria-label={user ? `打开 ${user.username} 的账号菜单` : '打开游客菜单'}
          title={user ? `${user.username}（个人主页与设置）` : '游客菜单（登录与设置）'}
          onKeyDown={(event) => {
            if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
          }}
        >
          <Avatar className="h-7 w-7 border border-[#28243c] bg-[#28243c]">
            <AvatarImage
              src={user ? user.avatar || undefined : guestAvatarUrl}
              alt={user ? user.username : '游客'}
              className="object-cover"
            />
            <AvatarFallback className="bg-[#28243c] text-[11px] text-white">
              {user ? user.username.slice(0, 1).toUpperCase() : '游'}
            </AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        className="w-44 border-[#28243c] bg-[#181628] text-zinc-200 z-[90]"
        data-editor-modal={open ? 'true' : undefined}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {user ? (
          <>
            <div className="px-2.5 py-1.5 text-[11px] font-medium text-zinc-400 truncate">
              {user.username}
            </div>
            <DropdownMenuSeparator className="my-1 bg-[#28243c]" />
            <DropdownMenuItem
              className="cursor-pointer focus:bg-[#28243c]"
              onClick={() => navigateWithGuard(() => setView('profile'))}
            >
              <UserIcon className="h-3.5 w-3.5" />
              个人主页
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer focus:bg-[#28243c]"
              data-testid="editor-account-web-settings"
              onClick={onOpenSettings}
            >
              <Settings className="h-3.5 w-3.5" />
              网页端设置
            </DropdownMenuItem>
            {(user.role === 'admin' || user.role === 'superadmin') && (
              <DropdownMenuItem
                className="cursor-pointer focus:bg-[#28243c]"
                onClick={() => navigateWithGuard(() => setView('admin'))}
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[#FF66AB]" />
                管理后台
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator className="my-1 bg-[#28243c]" />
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
          </>
        ) : (
          <>
            <DropdownMenuItem
              className="cursor-pointer focus:bg-[#28243c]"
              data-testid="editor-guest-login"
              onClick={() =>
                navigateWithGuard(() => {
                  window.location.href = loginUrlFor(window.location.pathname + window.location.search);
                })
              }
            >
              <LogIn className="h-3.5 w-3.5 text-[#FF66AB]" />
              使用 osu! 登录
            </DropdownMenuItem>
            <DropdownMenuItem
              className="cursor-pointer focus:bg-[#28243c]"
              data-testid="editor-account-web-settings"
              onClick={onOpenSettings}
            >
              <Settings className="h-3.5 w-3.5" />
              网页端设置
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
