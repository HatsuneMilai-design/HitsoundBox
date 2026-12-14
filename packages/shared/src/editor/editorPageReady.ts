// 编辑器什么时候算「内容好了」（跳转加载动画据此退场，lib/pageTransition.usePageReady）。
// 2026-10-09 用户要求：要等谱面背景图加载好——本机缓存恢复完（背景图已从本机读出并交给页面），
// 且没有背景图、或背景图已真正加载出来（<img> load；error 也算，免得卡住）。音频解码在后台，不等。

export interface EditorReadyInput {
  cacheReady: boolean;
  /** 当前背景图 ObjectURL（null = 没有背景）。 */
  bgUrl: string | null;
  /** 最近一次 load / error 的背景图 URL。 */
  bgLoadedUrl: string | null;
}

export function editorPageReady({ cacheReady, bgUrl, bgLoadedUrl }: EditorReadyInput): boolean {
  return cacheReady && (bgUrl === null || bgLoadedUrl === bgUrl);
}
