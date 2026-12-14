# 圈身比例与时间轴条身发布

2026-11-08 09:57:10（北京时间），已将[HitsoundBox](https://hitsoundbox.com)切到Worker 2f65b36c-b035-4894-b297-0ea98f808b59，deployment 7f97a3a0-ba16-490a-9dea-075c56899ed9，流量100%。源提交a63c53b1512e82ba92d9beefc475b1b6e6312006已在切流前原Git atomic push到私有origin/master和codex/circle-timeline-body-release，两个引用读回同提交。

保留原默认flat圆圈外观与已发布Venera字体，只让默认圆圈比条身约大2%。时间轴仅条身改为同一滑条渲染器的直线路径和圆帽；节点圈/数字/箭头/转盘布局保持，默认与Legacy皮肤配色和高亮继续生效。没有引入被用户否定的Argon圆圈换皮。

正式源码329套4448项、完整lint、app/node/cloud类型、4019静态/4060产物构建和dry-run通过。80后台输入/PNG原始SHA、16迁移和配置/依赖保护保持，沿用同源真实218后端测试，本轮未新跑。正式C没有混入主目录的菜单/返回导航在途改动。

本机16场/64帧，生产4场/16帧与各自实际播放/暂停/倒退、切皮肤和resize通过，PWA各1组验证v20→21、旧缓存清理、EditorView/字体/atlas原始缓存字节和离线壳/本机谱面恢复。浏览器API为明示本机匿名fixture，所有业务写拦截；生产静态资源来自实际服务器并对C/dist核验，不声称生产云保存或登录完成。独立只读HTTP65次、52资源以及公开库/音频SHA/HEAD/Range/皮肤匿名401检查通过。字体资源保持原字节。

日志251→252旧251条完整，域名/OAuth/DB-R2/cron*/15/免费套餐、schema4皮肤pins和共享引用保护保持。兼容回退Worker e3944099-0712-4150-846a-f497b5bea67f；禁止退到不识别皮肤pins/共享引用的旧Worker。原私人素材与OSK/OSZ/截图均未上传备份。Git暂存忽略规则和浏览器探针/离线响应通道的早期失败保留，不称首次全绿。

见[completion](completion.json)、[正式校验](local-validation.json)、[后端沿用](backend-reuse.json)、[生产HTTP](production-http.json)、[本机浏览器](local-browser/browser.json)、[生产浏览器](production-browser/browser.json)。
