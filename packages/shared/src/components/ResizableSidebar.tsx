/** 竖直分隔条；宽度与持久化逻辑在 lib/useSidebarWidth.ts。 */
export function SidebarHandle({ handleProps }: { handleProps: Record<string, unknown> }) {
  return (
    <div
      {...handleProps}
      className="group relative w-1.5 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-[#FF66AB]/40 focus:outline-hidden focus:bg-[#FF66AB]/50 active:bg-[#FF66AB]/60"
      title="拖动调整宽度 · 双击恢复默认 · 方向键微调"
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[#28243c] group-hover:bg-[#FF66AB]/70" />
    </div>
  );
}
