# 桌面客户端登录发布

2026-11-17 13:56:14（北京时间），正式站 hitsoundbox.com 切换至 Cloudflare Worker `78775882-c28d-4da9-b36b-401445627824`，部署 `b356ef0d-c859-4ceb-98c7-19deafc20c2a` 接管 100% 流量。

发布基线为 `a63c53b1512e82ba92d9beefc475b1b6e6312006`。正式站的 osu! 回调用于验证网页身份，桌面确认页要求核对客户端显示的验证码并同源提交。C++ 用 S256 验证值领取独立会话，重复兑换无法获取会话。新 D1 表由 Worker 惰性初始化，部署未运行批量 D1 迁移。Worker 域名、绑定和定时触发器沿用现行配置。

构建、类型检查和 lint 通过。Vitest 4462 项、隔离 Workerd 210 项全部通过。正式站健康检查返回 200，桌面请求创建返回 201，确认页成功加载，匿名读取授权和云端皮肤均返回 401。

使用已编译的 C++ `Release-legacy-sync` 和隔离资料目录执行真实 osu! 桌面授权。重启客户端后验证会话恢复。通过客户端界面上传合成皮肤 `HSB Desktop Cloud Smoke 1eae5d09f093`，从正式站云端列表下载为独立本机副本。PNG 和 WAV 均与导入素材的 SHA-256 一致。测试皮肤保留在个人云端列表。[客户端下载校验](native-cloud-roundtrip.json)

[静态资源 SHA-256 变化表](asset-delta.json)记录了 4061 个发布文件中变更的构建资源。旧文件副本存于 `rollback-asset-delta/`。Worker 构建入口 SHA-256 为 `39AABA56864C0B835F1029AB6D40FE57A0F9FFEBAB399694FEEBA98BDB35BE7D`。

回退 Worker 为 `2f65b36c-b035-4894-b297-0ea98f808b59`。附加的桌面授权表兼容前一版本，回退不需要删除 D1 数据。
