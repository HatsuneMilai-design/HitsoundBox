// 离开守卫（2026-10-08）：编辑器编辑过但没保存时，换页面前先弹窗问是否保存。
// 当前页面（编辑器）挂载时注册守卫；store 的 setView / setViewUser / setRoute 换到别的页面前经 requestLeave 询问。
// 守卫返回 true = 拦下（之后由守卫自己决定是否调用 proceed 真正离开），false = 放行。
// 刷新 / 关闭标签页走浏览器自带的 beforeunload 确认框（网页不能自定义），不经这里。

export type LeaveGuard = (proceed: () => void) => boolean;

let current: LeaveGuard | null = null;

/** 注册守卫（同时只有一个）；返回解绑函数（只清掉自己）。 */
export function setLeaveGuard(guard: LeaveGuard): () => void {
  current = guard;
  return () => {
    if (current === guard) current = null;
  };
}

/** 请求离开：没有守卫或守卫放行 → 立即执行 proceed，返回 true；被拦下 → 返回 false。 */
export function requestLeave(proceed: () => void): boolean {
  if (current?.(proceed)) return false;
  proceed();
  return true;
}
