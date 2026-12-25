// 离开守卫（2026-10-08）：编辑器编辑过但没保存时，换页面前先弹窗问是否保存。
// 当前页面（编辑器）挂载时注册守卫；store 的 setView / setViewUser / setRoute 换到别的页面前经 requestLeave 询问。
// 守卫返回 true = 拦下（之后由守卫自己决定是否调用 proceed 真正离开），false = 放行。
// 刷新 / 关闭标签页走浏览器自带的 beforeunload 确认框（网页不能自定义），不经这里。

export type LeaveGuard = (proceed: () => void) => boolean;

interface GuardEntry {
  guard: LeaveGuard;
}

const stack: GuardEntry[] = [];
let bypassing = false;

/** 注册守卫（栈式有序注册表，后注册优先；解绑只清掉自己，自动恢复前序守卫）。 */
export function setLeaveGuard(guard: LeaveGuard): () => void {
  const entry: GuardEntry = { guard };
  stack.push(entry);
  return () => {
    const idx = stack.lastIndexOf(entry);
    if (idx >= 0) stack.splice(idx, 1);
  };
}

/** 请求离开：没有守卫或所有守卫放行 → 立即执行 proceed，返回 true；任一守卫拦下 → 返回 false。 */
export function requestLeave(proceed: () => void): boolean {
  if (bypassing) {
    proceed();
    return true;
  }
  const snapshot = [...stack];
  const runProceed = () => {
    const prev = bypassing;
    bypassing = true;
    try {
      proceed();
    } finally {
      bypassing = prev;
    }
  };
  for (let i = snapshot.length - 1; i >= 0; i--) {
    if (snapshot[i].guard(runProceed)) return false;
  }
  runProceed();
  return true;
}
