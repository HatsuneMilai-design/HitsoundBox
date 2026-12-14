# osu!standard RC & MapsetVerifier 知识库维护指南

本目录是看板娘「十云」内置的 **osu!standard 过审规则（Ranking Criteria, RC）** 与 **MapsetVerifier（MV）检查报告规范** 知识库。采用纯数据 JSON 驱动，无需修改检索或工具代码即可持续迭代规则。

## 目录结构

- `manifest.json`：知识库元数据（模式、Schema 版本、最近核对日期、参考来源）。
- `rules/*.json`：按主题拆分的规则数组（`general`、`beatmapset`、`audio`、`resources`、`metadata`、`spread`、`settings`、`timing`、`hitsounds`、`compose`、`mapset-verifier`）。
- `../mascotRcKnowledge.ts`：静态汇总全部规则并提供中英文同义词检索与 `deprecated` 过滤，由 esbuild 零运行时开销打入 Cloud Worker。

## 规则条目字段规范

```json
{
  "id": "std-compose-offscreen",
  "category": "Compose",
  "title": "禁止物件超出 4:3 游戏区域",
  "severity": "Problem",
  "mvCheck": "CheckOffscreenObjects",
  "keywords": ["超屏", "offscreen", "4:3", "playfield", "边界"],
  "summary": "所有圆圈、滑条及滑条路径都必须在 4:3 标准画面范围内。",
  "details": "具体数值、例外条件与修复建议...",
  "mvExample": "[Problem] Compose: Offscreen hit object at 01:12:450 (24) — ...",
  "updatedAt": "2026-11-30",
  "source": "osu!standard RC - Ruleset Specific / Compose",
  "deprecated": false
}
```

### 字段说明
- `id`：全库唯一标识，推荐使用 `<domain>-<topic>` 小写短横线命名，修改文案时保持 `id` 稳定。
- `category`：必须为 `General` / `Beatmapset` / `Audio` / `Resources` / `Metadata` / `Spread` / `Settings` / `Timing` / `HitSounds` / `Compose` / `MapsetVerifier` 之一。
- `severity`：`Problem`（红标，必然卡过审）、`Warning`（黄标，需人工与 MV 上下文判断）、`Minor`（灰标，细节建议）、`Info`（规范/说明）。
- `mvCheck`：对应的 MapsetVerifier 检查项名或规范编号。
- `keywords`：中英文检索关键词数组（含常见简称与术语）。
- `deprecated`（可选）：设为 `true` 时，规则会保留在仓库作历史留档，但不会进入线上检索结果。

## 如何更新与验证

1. **修改现行规则**：编辑对应 `rules/<topic>.json` 中的 `summary` / `details` / `severity` / `keywords`，并将该条 `updatedAt` 与 `manifest.json` 的 `lastReviewed` 同步为最新日期。
2. **新增规则**：在对应分类 JSON 末尾追加一条新记录，或在 `mascotRcKnowledge.ts` 中注册新的主题 JSON 文件。
3. **废弃旧规则**：为旧条目添加 `"deprecated": true`（不要直接破坏已有 `id` 引用）。
4. **本地自检**：在 `codex` 目录运行：
   - `npx.cmd vitest run tests/cloud/mascotRcKnowledge.test.ts tests/cloud/mascot.test.ts`
   - `npx.cmd tsc -p cloud/tsconfig.json --noEmit`
   - `node cloud/scripts/build.mjs`
