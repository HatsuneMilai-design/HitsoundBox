# 依赖、受控密钥与静态产物安全复核

检查时间：2026-10-10 11:32–11:35，Asia/Shanghai。

本次只读检查依赖和源码，仅在本目录写报告。未安装或升级依赖，未重新构建或部署，未执行生产写操作或压力测试。

## 结论

本检查范围内未发现可确认的当前漏洞。此结论只覆盖 npm 已公布的依赖漏洞、当前受控文件的指定秘密模式、已有 dist 产物与五个生产静态路径；不代表完整应用没有漏洞。

## npm 官方审计

通过本机代理 `http://127.0.0.1:7892` 查询 `https://registry.npmjs.org`，命令为 `npm audit --json --registry=https://registry.npmjs.org --proxy=http://127.0.0.1:7892`。

| 范围 | npm 报告依赖总数 | 低 / 中 / 高 / 严重漏洞 | 退出码 | 原始报告 |
| --- | ---: | --- | ---: | --- |
| 根目录 | 372 | 0 / 0 / 0 / 0 | 0 | root-npm-audit.json |
| cloud | 153 | 0 / 0 / 0 / 0 | 0 | cloud-npm-audit.json |

没有需要分析实际可达性的 npm 告警。该审计不覆盖尚未公布的漏洞或应用业务逻辑缺陷，也不能证明所有 WASM 解压库实现都安全。

## 当前受控文件秘密扫描

扫描 `git ls-files` 返回的 547 个文件中的 421 个文本文件，排除锁文件和二进制。

- OSU_CLIENT_SECRET、RELAY_KEY、OSU_RELAY_KEY 及常见 Cloudflare/GitHub/API secret 变量的非占位长字面量：零候选。
- GitHub、OpenAI、AWS、Slack token 签名与私钥头：零候选。
- 扫描输出只记录文件、行、类别和长度，不输出秘密值。
- 未读取被忽略的本机秘密文件，未重新扫描 git 历史。历史旧密钥已作废的事实沿用交接记录，未将非秘密账号、客户端或管理员 ID 算作凭据。

脚本与详细清单：`scan-repository-assets.mjs`、`repository-assets-scan.json`。

## 实际 dist 产物

当前 dist 共 66 个文件，主包为 `assets/index-D8hW61DE.js`。

- 无 `.map`、`.env`、`.osu/.osz`、数据库、日志、私钥、脚本或 `tmp-phase9`、`*-probe.html` 开发资源。
- JS / HTML / JSON 未匹配 inspect 的 `code-path`、本机源码绝对路径、秘密配置名或 sourceMappingURL 指令。
- 生产排除插件在 `vite.config.ts:20`，规则在 `scripts/devOnlyAssets.ts:13–22`。
- `dist/_headers` 包含 nosniff、frame 限制与 CSP；blob 与 wasm 许可是当前编辑器功能所需，不作为漏洞报告。

## 少量生产路径验证

只对自有生产站点发出五个 GET，结果详见 `production-static-paths.json`。

| 路径 | 状态 | Content-Type | 字节数 | 判断 |
| --- | ---: | --- | ---: | --- |
| `/` | 200 | text/html | 11556 | SPA 首页 |
| `/audio-probe.html` | 200 | text/html | 11556 | SPA fallback |
| `/stretch-probe.html` | 200 | text/html | 11556 | SPA fallback |
| `/tmp-phase9/MIMI%20-%20Slowly%20Night.osz` | 200 | text/html | 11556 | SPA fallback，没有返回谱面 |
| `/.env` | 200 | text/html | 11556 | SPA fallback，没有返回环境文件 |

五个正文 SHA-256 完全一致。不能把不存在路径的 HTTP 200 当作秘密或开发资源暴露；本次实际响应均为同一首页 HTML。

## 定向回归

执行 `vitest run tests/repoHygiene.test.ts tests/devOnlyAssets.test.ts tests/securityHeaders.test.ts tests/wranglerAssets.test.ts --reporter=dot`：4 个测试文件、16 项全部通过。

默认沙箱的代理连接 EACCES 与 Vitest realpath EPERM 在获准 escalation 后消失，属于执行环境限制。本次没有运行全量 Vitest，也没有将 lint 类型债务列为漏洞。
