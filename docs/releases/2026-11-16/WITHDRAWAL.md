# 在 osu! 里打开已撤回

用户要求撤回线上功能。2026-11-16 14:55:31（北京时间），[HitsoundBox](https://hitsoundbox.com) 将 100% 生产流量切回 Worker `2f65b36c-b035-4894-b297-0ea98f808b59`，本次部署为 `32f628f3-0530-4bf8-a417-15a6a669040d`。切换前核实 `93a1c4f4-fe63-4d73-92c5-73ad413473b2` 是最后一次发布，当中仅包含本功能及其发布配套。

恢复源码 `a63c53b1512e82ba92d9beefc475b1b6e6312006` 和 PWA v21。本机发布目录的 4,060 个静态文件逐项核对一致。线上 57 次匿名 GET／HEAD 验证通过，47 项静态资源与上版字节一致。助手下载地址返回 SPA 页面。浏览器确认新入口已移除，原「导出 .osz」仍下载包含最新编辑和原音频的谱面包。验证未写入生产业务数据。

证据见[切流结果](withdrawal-deployment.json)、[生产 HTTP](withdrawal-production-http.json)和[生产导出核验](withdrawal-production-export.json)。
使用原 v22 正式资源启动已有缓存环境，再连接线上 v21 验证缓存切换以及刷新后入口移除。见[原有会话验证](withdrawal-production-pwa.json)。

