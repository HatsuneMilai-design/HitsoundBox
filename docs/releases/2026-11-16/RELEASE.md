# 在 osu! 里打开

北京时间 2026-11-16 14:38:26 发布到 [HitsoundBox 编辑器](https://hitsoundbox.com/editor)。文件菜单的「在 osu! 里打开」先保存本机进度，再由 Windows 本机助手将含最新修改与音频的谱面包交给系统默认的 osu! 客户端。连接失败时可以重试或手动下载 `.osz`。

- 源码为 `b44de22161824bf56a3f35d6f458d1f8d9fa2252`，发布前已原子推送到私有仓库的 `master` 及 `codex/open-in-osu-release`。
- Cloudflare Worker `93a1c4f4-fe63-4d73-92c5-73ad413473b2` 通过部署 `3be7a898-7c22-40f4-b9e2-1a809dddb2d7` 接管 100% 流量。兼容回退版本为 `2f65b36c-b035-4894-b297-0ea98f808b59`。
- 正式源码通过 329 组共 4,449 项测试、ESLint、前后端类型检查和部署预检。正式构建共 4,061 个静态文件。本机路径别名曾令构建和中继路径测试失败，切换到实际磁盘路径后重跑通过。
- 生产完成 57 次匿名 HTTP 核验，48 项静态资源与构建字节一致。浏览器 6 项、PWA v22 缓存升级与离线 3 项通过。桌面交接使用模拟助手，生产核验未写入业务数据或实际 osu! 谱库。
- 更新日志新增一条并保留此前的 252 条。正式发布继续使用原域名、数据绑定和 15 分钟定时任务，本轮无需数据迁移。

证据见[流量状态](deployment.json)、[生产 HTTP](production-http.json)、[生产浏览器](production-browser.json)与[生产 PWA](production-pwa.json)。
