---
trigger: glob
globs: "packages/shared/**, desktop/src/**, web/src/**"
description: "HitsoundBox 双端统一 UI 组件库原语、禁用清单、全站动效规范与自动化校验门禁"
---

# 统一 UI 组件库与全站动效规范

默认自动调用，无需用户提醒（仅当用户明确提出「不需要统一库/不需要动效」时例外）。

## 唯一组件入口

- 所有双端可复用交互组件统一沉淀在 `packages/shared/src/components/ui/`，通过 `@/components/ui` 总入口导出。
- `desktop/src/components/ui/*` 与 `web/src/components/ui/*` 仅保留 forwarding shim，并由 `npm.cmd run verify:shared` 校验同步。

## 强制原语映射表与禁令

| 控件场景 | 必须使用 | 禁令 |
| :--- | :--- | :--- |
| 滑块 / 音量条 / 参数条 | `HsbSlider`、`HsbSliderField` | **禁止**裸 `<input type="range">` |
| 复选框 / 开关 | `HsbCheckbox`、`HsbSwitch` | **禁止**裸 `<input type="checkbox">`；**禁止**各自手写 `role="switch"` |
| 分段胶囊 / 音效组切换 | `SegmentedControl`、`SampleSetPicker` | 禁止手写重复样式 |
| 状态标签 / 徽章 | `StatusBadge` | 禁止手写重复样式 |
| 分页 / 加载更多 | `Pagination` | 禁止手写重复样式 |
| 确认 / 提示 / 输入框 | `confirmDialog()`、`alertDialog()`、`promptDialog()` + 根节点 `ConfirmDialogHost` | **严禁**调用原生 `alert` / `confirm` / `prompt`（含 `window` / `globalThis` / `self` 及裸调） |
| 轻提示（Toast） | `sonner`（从 `@/components/ui` 导出） | 禁止自写或使用原生弹窗替代 |
| 空态 / 错误条 / 加载态 | `EmptyState`、`ErrorBanner`、`LoadingSpinner` | 禁止手写重复样式 |
| 动效与卡片容器 | `SurfaceCard`、`RevealGroup`、`CollapsePanel`（或自动命中 `motion.css` 类名） | — |
| 其余基础控件 | `CommitNumberInput`、`AppSelect`、`Button`、`Dialog`、`Input`、`Textarea`、`Label`、`ScrollArea`、`Avatar`、`DropdownMenu`、`HoverCard` | 禁止浏览器原生白框 |

## 全站统一动效规范

- **唯一入口**：`packages/shared/src/styles/motion.css`（由双端 `src/styles/motion.css` shim 转接并经 `src/styles/lazer.css` 引入），参考活动页 `.ne-card` 的「稳重发光」风格：阻尼曲线 `--hsb-ease`、粉边 + 激活紫粉底色渐变、轻快按压缩放、合成层渐进入场与卡片网格交错揭示。
- **默认继承**：新增页面、卡片、按钮或折叠面板自动复用 `<SurfaceCard>` / `<RevealGroup>` / `<CollapsePanel>` 或 `.hsb-motion-card` / `.hsb-motion-reveal` / `.hsb-motion-collapse`。
- **自动排除**：高频音频编辑区（`.editor-view`、虚拟列表行 `.hsb-bml-list *`、音效树 `[data-testid='sls-tree'] *`）及显式声明 `data-motion="none"` 的元素（仅在处于高频画布或用户明确要求时关闭）。
- **无障碍与性能**：始终遵守 `prefers-reduced-motion` 与 `data-performance-mode="true"`。

## 自动化门禁

改动 UI 或新增页面后，**必须**通过以下两项校验：

- `npm.cmd run verify:shared`
- `npm.cmd run verify:ui`（`scripts/verify-ui-library.mjs`）
