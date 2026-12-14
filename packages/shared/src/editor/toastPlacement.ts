/** 在正常布局中跟随工具轨；中央区域过窄时仍保证状态提示在视口内。 */
export function fitEditorToast(anchor: { left: number; top: number }, viewport: { width: number; height: number }, maxWidth = 360) {
  const width = Math.max(1, Math.min(maxWidth, viewport.width - 16));
  return {
    left: Math.max(8, Math.min(anchor.left, viewport.width - width - 8)),
    top: Math.max(8, Math.min(anchor.top, viewport.height - 80)),
    width,
  };
}
