# HitsoundBox 苹果卡片美学与现代设计体系规范

> **状态**：阶段 1 基础层 Token 与 `SurfaceCard` 原语已合入 `packages/shared`（其余页面改造按阶段 2–3 渐进推进）  
> **适用范围**：`desktop/`（Tauri v2 + React）、`web/`（React PWA）、`packages/shared/`（共享 UI 与动效原语）  
> **前置对齐**：[`web/src/styles/lazer.css`](../../web/src/styles/lazer.css) · [`packages/shared/src/styles/motion.css`](../../packages/shared/src/styles/motion.css) · [`packages/shared/src/components/ui/motion.tsx`](../../packages/shared/src/components/ui/motion.tsx) · [`web/src/index.css`](../../web/src/index.css) · [`packages/shared/src/editor/ui/tokens.css`](../../packages/shared/src/editor/ui/tokens.css)

## 文档定位与适用边界

1. **品牌融合原则**：本规范并非将 HitsoundBox 复刻为纯白或纯灰的 macOS 界面，而是保留现有深蓝紫画布（`#0b0a14` → `#1a172b`）与 osu! 粉（`#ff66ab`）品牌基因，引入苹果体系的**几何秩序、光学真实感、排版层级与物理阻尼**，提升长期耐看度与桌面级质感。
2. **双密度隔离原则**：
   - **浏览页（Comfortable 规范）**：首页、活动、更新日志、设置页、音效工坊、谱面库、下载页、弹窗与浮层，采用宽松留白、同心大圆角（`16px–22px`）、光学高光与双层阴影。
   - **高频编辑器（Pro App 高密度规范）**：`.editor-view`、虚拟列表 `.hsb-bml-list *`、音效树 `[data-testid='sls-tree'] *` 与 `[data-motion='none']` 区域，保持 Logic Pro 式高密度（圆角 `6px–10px`、间距 `6px–8px`、纯实色分层、零冗余入场动画、满配 `tabular-nums`），保障 60fps 编辑效率。
3. **无障碍与性能红线**：所有光学材质与动效必须兼容 `prefers-reduced-motion`、`prefers-reduced-transparency` 与 `:root[data-performance-mode='true']` 性能模式降级。

---

## 一、三大卡片谱系与材质铁律

苹果并非单一卡片风格，而是按**信息密度**与**空间层级**划分三种明确谱系：

| 谱系 | 苹果代表场景 | 核心特征 | HitsoundBox 适用场景 |
| :--- | :--- | :--- | :--- |
| **1. 经典 HIG 实用卡片** | App Store Today、Apple Music、macOS 系统设置分组 | 实色/微透基底、克制留白、强排版层级、靠明度阶梯与细分割线分层，几乎无装饰发光 | 设置页分组卡、更新日志卡、谱面/音效列表卡、侧边栏常规面板 |
| **2. 官网 Bento Grid** | Apple 发布会特性页、系统介绍页 | 模块化不等宽网格、每卡单一视觉焦点、大圆角（`22px–28px`）、强深浅对比与局部高光 | 首页 Hero/欢迎区、新手指引/活动展示、桌面端下载页 |
| **3. Liquid Glass 液态玻璃** | iOS 26 / macOS Tahoe 控制层、浮层、导航胶囊 | 半透明折射材质、高饱和背景穿透（`saturate(160%–200%)`）、方向性渐变镜面高光边 | Dialog / Popover、下拉菜单、Toast、顶部/底部导航胶囊、悬浮播放/音量 HUD |

> **材质第一铁律**：**内容层用实色（Solid Surface）保证可读性与滚动帧率；控制层/浮层才用玻璃（Glass/Vibrancy）表达空间悬浮。** 严禁大面积「玻璃叠玻璃」。

---

## 二、材质与几何工程规范

### 2.1 同心圆角定律（Concentric Radii）与连续曲率

嵌套容器的内外圆角必须同心，避免角落出现厚薄不均的「月牙留白」：

$$R_{\text{outer}} = R_{\text{inner}} + P_{\text{padding}}$$

| 容器层级 | 推荐 `R_outer` | 典型 `padding` | 推算 `R_inner` | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| Bento 大卡 | `22px–24px` | `16px` | `8px`（下限保底 `6px`） | 若紧凑内边距 `8px`，则 `R_inner = 14px–16px` |
| 标准业务卡片 | `16px` | `12px` | `6px`（或 `R_outer: 20px, P: 12px → R_inner: 8px`） | 封面图、嵌套子卡、主操作块均遵循该关系 |
| 子卡 / 弹层 | `12px` | `6px–8px` | `6px` | 下拉菜单、HoverCard、内嵌提示条 |
| 基础控件 | `8px` | — | — | 按钮、输入框、分段项（编辑器内收敛至 `6px`） |

原生 iOS / macOS 使用超椭圆连续曲率（Squircle）。在 Web / WebView 环境中（`corner-shape: squircle` 全面普及前），通过**略增圆角（`+2px`）+ 柔和内高光**逼近视觉曲率过渡。

### 2.2 深色模式明度阶梯（Elevation by Luminance）

深色环境下阴影可见度有限，Z 轴高度优先由**背景明度抬升**表达：

| 层级 | 语义角色 | 深色建议明度关系 | 典型映射 |
| :--- | :--- | :--- | :--- |
| **L0** | Canvas 画布底层 | 最暗基准 | `#0b0a14`（叠极弱环境光晕） |
| **L1** | Solid Card 基础卡片 | 较 L0 抬升 `+4% ~ +6%` | `#1a172b` |
| **L2** | Elevated / Inset 子卡 | 较 L1 再抬升 `+3% ~ +5%` | `#232136` 或叠加 `--hsb-fill-*` |
| **L3** | Floating Glass 浮层/弹层 | 半透明 + `blur(20px–28px) saturate(180%)` | `rgb(20 18 34 / 82%–88%)` |

### 2.3 方向性光学边缘（Specular Rim）

假设主光源来自正上方，用低透明度混合色取代生硬实色灰边：

- **标准深色光学双描边**：
  - 外框：`1px solid rgb(215 208 255 / 9%)`（低透明微冷白，自动吸收底色）
  - 顶边高光：`inset 0 1px 0 0 rgb(255 255 255 / 11%)`
  - 底边暗折角：`inset 0 -1px 0 0 rgb(0 0 0 / 28%)`
- **Hover 材质反馈**：顶边高光提升至 `rgb(255 255 255 / 18%)`，外框仅在需要强调时带微弱紫粉氛围边（`rgb(255 102 171 / 28%–32%)`），避免全站多卡页出现刺眼霓虹边框。
- **Liquid Glass 折射渐变边（浮层 / 导航胶囊）**：通过伪元素 `padding: 1px` 配合 `linear-gradient(180deg, rgb(255 255 255 / 22%), rgb(255 255 255 / 4%) 45%, rgb(255 255 255 / 10%))` 与 `mask-composite: exclude` 实现 1px 折光描边。

### 2.4 双层物理投影（Contact + Ambient）

单层大模糊黑影易发灰发脏，统一拆分为两层：

1. **接触影（Contact Shadow）**：短距离锚定轮廓，例如 `0 1px 2px rgb(0 0 0 / 48%)`。
2. **环境弥散影（Ambient Shadow）**：负扩展大扩散表达悬浮高度，例如 `0 12px 30px -14px rgb(0 0 0 / 68%)`。
3. **色染投影（可选）**：带封面图的音乐/谱面卡可在底层微弱叠加主题暗紫或主色调，避免死黑。

---

## 三、排版与卡片内版式构图规范

### 3.1 四大字体光学法则

1. **非线性光学字距（Optical Tracking）**：
   - 大标题（Display，≥ 24px）：**负字距** `-0.02em ~ -0.035em`，聚合字形轮廓。
   - 正文（Text，14px–16px）：微负或零字距 `-0.01em ~ 0`。
   - 小字 / 眉标（Caption / Eyebrow，11px–12px）：**正字距** `+0.01em ~ +0.06em`（全大写英文眉标建议 `+0.06em`）。
2. **反向行高收敛（Inverse Leading）**：
   - Hero / Bento 大标题（28px–48px）：`1.08–1.16`
   - 卡片标题（16px–20px）：`1.25–1.35`
   - 正文描述（14px–15px）：英文 `1.45–1.55`，**中文段落增加约 `+0.1` 至 `1.55–1.65`**
   - 元信息 / 徽标（11px–12px）：`1.25–1.35`
3. **跨档字重对比（Skip a Weight）**：
   - 同一卡片优先只用两档字重：标题 `600`（大展示标题 `700`）vs 正文/元信息 `400`。
   - 避免依赖 `500` 与 `400` 区分主次（Windows 100% 缩放屏下两者容易塌陷）。
4. **数字与现代断行**：
   - BPM、时长、星级、版本号、进度、日期、计数统一启用 `font-variant-numeric: tabular-nums; font-feature-settings: 'tnum' 1;`。
   - 卡片与 Bento 标题加 `text-wrap: balance;` 消除孤字；多行简介加 `text-wrap: pretty;`。

### 3.2 四级语义文字灰度（Label Hierarchy）

深色模式优先用微蓝紫灰（与画布色相一致）控制视线层级，避免纯 `#ffffff` 炫光与死板纯灰：

| 层级 | Apple HIG 语义 | 推荐透明度 / 色值 | 典型用途 |
| :--- | :--- | :--- | :--- |
| **L1 Primary** | `label` | `92%–96%`（`#f5f3fb`） | 卡片主标题、核心数值、主操作文字 |
| **L2 Secondary** | `secondaryLabel` | `62%–68%`（`#a9a3c4`） | 副标题、作者/谱师名、描述摘要 |
| **L3 Tertiary** | `tertiaryLabel` | `48%–56%`（`#938cbe`，与 `--hsb-subtle` 一致，确保 `#1a172b` / `#181528` / `#362246` 上对比度均 ≥ 4.5:1） | 时间戳、次要标签、单位、占位符 |
| **L4 Quaternary** | `quaternaryLabel` | `18%–28%`（`rgb(180 174 216 / 28%)`） | 禁用态、装饰分隔符（`·`、`/`）、水印 |

### 3.3 卡片版式构图与间距不等式

- **单一视觉锚点法则（1-Anchor Rule）**：每张卡片仅设 1 个第一眼焦点（封面图 / 超大指标数字 / 左对齐主标题三选一）；数字 + 单位组合必须使用 `align-items: baseline` 基线对齐。
- **四段式阅读动线**（活跃视觉层级不超过 3 层）：

```text
┌───────────────────────────────────────────────────┐
│  EYEBROW / KICKER  (11px, 600, +0.06em, L3/品牌色) │  ← 可选，1 行
│  Card Primary Title (15–18px, 600, -0.02em, L1)    │  ← 必选，balance
│  Secondary metadata · 182 BPM · 03:24 (13px, L2)   │  ← 必选，tabular-nums
│                                                   │
│  [主操作 / 状态胶囊]                  次要操作 →    │  ← 底部锚定，间距 ≥ 16px
└───────────────────────────────────────────────────┘
```

- **亲密性间距不等式（Proximity Inequality）**：

$$\text{同组内间距 } (4\text{–}6\text{px}) \;<\; \text{区块间距 } (12\text{–}16\text{px}) \;<\; \text{卡片内边距 Padding } (16\text{–}24\text{px})$$

- **对齐原则**：信息类卡片 95% 采用严格左对齐（F 型扫视）；仅纯展示型 Bento 大卡或空态允许居中。Bento 网格纵横间隙等宽（常规 `12px–16px`，宽屏 `16px–20px`）。

### 3.4 跨端字体栈（macOS / Windows）

- **Display 标题栈**：`-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI Variable Display', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif`
- **Text 正文栈**：`-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif`
- **渲染提示**：`text-rendering: optimizeLegibility; -webkit-font-smoothing: antialiased;`
- **Windows CJK 注意**：`Microsoft YaHei UI` 缺失部分 `500` 字重且英文/中文基线存在轻微差异，大标题与分组头统一使用 `600 / 700`。

---

## 四、深色色彩科学与环境色渗透

1. **强调色降纯提亮与配额控制**：
   - 深色画布上高纯度亮色易引发视网膜色散，强调色应在亮色版基础上提高明度 `8%–12%`、微降饱和度 `5%–10%`。
   - 遵循 **85-12-3 配额原则**：高饱和 `#ff66ab` 仅用于主 CTA、播放进度、选中态指示器；强调文字与次级高亮优先使用提亮降纯的 `--hsb-accent-text: #ffb4d5`。
2. **4 级半透明 `Fill` 体系**：
   - 按钮底、输入框底、内嵌胶囊标签底采用半透明白（`rgb(255 255 255 / 5% | 8% | 12% | 16%)`），取代硬编码实色灰（如 `#232136` / `#29263f`），保证控件在 L0/L1/L2 任意层级都维持一致对比度差。
3. **Vibrancy 环境色渗透**：
   - 媒体/封面相关浮层或氛围卡可叠加 `8%–14%` 封面主色微透底，搭配 `backdrop-filter: blur(20px–28px) saturate(160%–200%)`。
4. **状态色克制**：
   - 成功/警告/错误大面积容器仅使用 `10%–14%` 透明底 + `25%–35%` 细描边，禁止高饱和大面积实心警示色块。

---

## 五、物理微动效与弹簧模型

### 5.1 三档核心曲线（SwiftUI Physics → CSS）

```css
:root {
  --hsb-spring-smooth: cubic-bezier(0.22, 1, 0.36, 1);

  --hsb-spring-snappy: linear(
    0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%,
    1.017, 1.041, 1.038 24.4%, 1.014 31.1%, 1.002 38.6%, 1
  );

  --hsb-spring-bouncy: linear(
    0, 0.004, 0.016, 0.035, 0.063, 0.098, 0.141 13.6%, 0.25, 0.391, 0.563, 0.765,
    1, 0.891 40.9%, 0.848, 0.813, 0.785, 0.766, 0.754, 0.75, 0.754, 0.766, 0.785,
    0.813, 0.848, 0.891 68.2%, 1 72.7%, 0.973, 0.953, 0.941, 0.938, 0.941, 0.953,
    0.973, 1, 0.988, 0.984, 0.988, 1
  );
}
```

- **Smooth（临界阻尼，`bounce = 0`）**：承担约 90% 的界面动效（卡片状态、弹窗、抽屉、材质过渡），快起慢收、零晃动过冲。
- **Snappy（微弹）**：用于开关、分段胶囊滑块、Popover / Menu 弹出。
- **Bouncy（轻弹）**：仅用于图标状态切换（收藏、播放/暂停 Morph 等微型元素）。

### 5.2 面积—时长/幅度反比表

| 交互场景 | 推荐时长 | 曲线 | 设计约束 |
| :--- | :--- | :--- | :--- |
| 按压反馈（`:active`） | `80–110ms` | Smooth | 按钮 `scale(0.97)`；大卡片仅 `scale(0.99)` |
| Hover 材质 / 色彩 / 高光 | 进 `160ms` / 出 `240ms` | Smooth | 非对称时长消除快速扫过卡片网格的闪烁；不做大幅 `translateY` 抖动 |
| 开关 / 分段胶囊滑块 | `240–300ms` | Snappy | 滑块位移与文字色过渡同步 |
| Popover / 菜单弹出 | `200–260ms` | Snappy | `transform-origin` 对准触发锚点，`scale(0.96) → 1` |
| 折叠面板 / 抽屉 / Sheet | `280–360ms` | Smooth | 容器与内部内容同步变化 |

### 5.3 可中断性与降级铁律

- **可中断性**：交互状态优先使用 CSS `transition` 而非一次性 `animation`，确保用户快速反复划过或中途取消时无缝反向折返。
- **克制交错（Stagger）**：单元素延迟 `20–32ms`，总延迟上限 `180–240ms`（超过 8 项不再叠加延迟）。
- **降级开关**：必须遵守 `prefers-reduced-motion: reduce` 与 `:root[data-performance-mode='true']`（关闭毛玻璃、大阴影发光与入场/折叠动画，保留清晰的边框/底色状态反馈）。

---

## 六、图标语言（SF Symbols → `lucide-react`）与桌面端空间架构

### 6.1 图标视觉符号规范

1. **笔触重量匹配字重（Weight Parity）**：
   - `12px–14px` 元信息/正文旁图标 → `strokeWidth={1.65}`（搭配 `14px` 图标）
   - `15px–18px` 按钮/导航图标 → `strokeWidth={1.75}`（取代 `lucide-react` 默认略粗的 `2.0`）
   - `20px–24px` 大功能/空态图标 → `strokeWidth={1.5}`
   - 图标与文字间距统一为 `6px`（紧凑）或 `8px`（标准）。
2. **分层与状态填充（Hierarchical / Filled on Active）**：
   - 未选中态采用描边（Outline）；导航/收藏等选中态叠加同色低透明内填充（如 `fill="rgb(255 102 171 / 18%)"`），提升辨识度与色弱友好性。
3. **光学对齐补偿**：
   - 播放三角形（`Play`）等几何不对称图标需向右微偏 `translateX(0.06em)`（约 `1px`）达到视觉居中。
4. **符号微动效**：
   - 复用 [`PlayPauseMorphIcon`](../../packages/shared/src/components/ui/motion.tsx) 的路径形变思路，保持简洁可中断。

### 6.2 macOS 桌面端空间架构

```text
┌──────────────┬───────────────────────────────────────┬────────────────┐
│ ● ● ●        │  Unified Titlebar / Toolbar (44–52px) │  Inspector     │
├──────────────┤  [标题/面包屑]      [搜索/分段] [动作]  ├────────────────┤
│              │                                       │                │
│  Sidebar     │         Content Canvas (L0)           │  属性 / 详情   │
│  (退后半透)   │     ┌───────────┐  ┌───────────┐     │  (按需折叠)     │
│  64px / 240px│     │ Solid Card│  │ Solid Card│     │  260–320px     │
│              │     └───────────┘  └───────────┘     │                │
└──────────────┴───────────────────────────────────────┴────────────────┘
```

- **Chrome 退后、内容主导**：侧边栏使用低对比度或半透玻璃，选中态采用圆角胶囊底（`8px–10px`）+ 顶边微高光；主画布与侧边/Inspector 之间使用 `1px` 半透明分割线（`rgb(255 255 255 / 7%)`）。
- **统一顶栏与滚动边缘融合**：内容滚动穿过工具栏下方时，顶栏从透明融于环境光平滑过渡为毛玻璃 + `1px` 微光底边。
- **导航扁平化**：顶层导航控制在 `5–7` 项，用 `11px Eyebrow` 分组；子视图优先用页内分段切换或侧滑详情。
- **浮层三级分工**：
  - 轻量单步调节 → **Popover**（锚点弹出、点外即关）
  - 明确提交/中断流程 → **Modal Sheet**（大圆角玻璃卡 + 背景轻度压暗 `blur(6px)`）
  - 高频对照编辑 → **Docked Inspector / 可折叠面板**（不遮挡画布）

---

## 七、HitsoundBox 现状对标、Token 草案与分阶段落地路线图

### 7.1 现状对标清单

| 维度 | 当前代码现状 | 升级目标（保留粉紫品牌基因） |
| :--- | :--- | :--- |
| **圆角系统** | [`lazer.css`](../../web/src/styles/lazer.css) 与各业务 CSS 散落硬编码 `16px/14px/12px/10px/6px` | 引入同心圆角 Token 梯队，嵌套元素遵循 `R_inner = max(6px, R_outer - padding)` |
| **材质分层** | 卡片普遍直接用 `--hsb-glass` 或单色 `#1a172b`，内容与浮层边界模糊 | 拆分为 `solid`（内容列表/设置/日志）、`bento`（展示大卡）、`glass`（弹窗/浮层/胶囊） |
| **边缘光学** | `inset 0 1px 0 rgb(255 255 255 / 4%~5%)`，立体感偏弱 | 升级为顶边 `11%` 高光 + 底边 `28%` 暗折角 + 中性半透明外框 `9%` |
| **阴影模型** | 单层大扩散黑影 `0 12px 32px -14px rgb(0 0 0 / 70%)` | 改为 Contact + Ambient 双层物理投影 |
| **Hover 反馈** | [`motion.css`](../../packages/shared/src/styles/motion.css) 全站统一亮高饱和粉边 `58%` | Hover 仅明度微抬 + 高光增强 + 淡紫粉氛围边 `28%–32%`；Active / Focus 才点亮完整 osu! 粉 |
| **排版与数字** | [`index.css`](../../web/src/index.css) 与 [`tokens.css`](../../packages/shared/src/editor/ui/tokens.css) 字体栈不一致，`tabular-nums` 分布零散 | 统一跨端 Apple/Segoe Variable 字体栈、Type Scale、L1–L4 文字色、`tabular-nums` 与 `text-wrap: balance` |
| **透明 Fill 与微动效** | 控件底色多写死实色灰；缺乏 `snappy` 弹簧与大卡片 `scale(0.99)` 区分 | 补齐 `--hsb-fill-1..4`、`--hsb-spring-snappy` 与非对称 Hover 时长 |

### 7.2 共享 CSS Token 草案（`packages/shared/src/styles/motion.css` / `lazer.css`）

```css
:root {
  --hsb-radius-bento: 22px;
  --hsb-radius-card: 16px;
  --hsb-radius-subcard: 12px;
  --hsb-radius-control: 8px;

  --hsb-fill-1: rgb(255 255 255 / 5%);
  --hsb-fill-2: rgb(255 255 255 / 8%);
  --hsb-fill-3: rgb(255 255 255 / 12%);
  --hsb-fill-4: rgb(255 255 255 / 16%);

  --hsb-rim-top: inset 0 1px 0 0 rgb(255 255 255 / 11%);
  --hsb-rim-bottom: inset 0 -1px 0 0 rgb(0 0 0 / 28%);
  --hsb-rim-hover: inset 0 1px 0 0 rgb(255 255 255 / 18%);
  --hsb-border-subtle: rgb(215 208 255 / 9%);
  --hsb-border-hover-apple: rgb(255 102 171 / 32%);

  --hsb-shadow-apple-card:
    var(--hsb-rim-top),
    var(--hsb-rim-bottom),
    0 1px 2px rgb(0 0 0 / 48%),
    0 12px 30px -14px rgb(0 0 0 / 68%);
  --hsb-shadow-apple-hover:
    var(--hsb-rim-hover),
    var(--hsb-rim-bottom),
    0 2px 6px rgb(0 0 0 / 46%),
    0 18px 38px -14px rgb(0 0 0 / 74%),
    0 0 0 1px rgb(255 102 171 / 14%);
  --hsb-shadow-apple-glass:
    inset 0 1px 0 0 rgb(255 255 255 / 16%),
    inset 0 0 0 1px rgb(255 255 255 / 5%),
    0 2px 8px rgb(0 0 0 / 45%),
    0 22px 52px -16px rgb(0 0 0 / 78%);

  --hsb-font-display:
    -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI Variable Display',
    'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif;
  --hsb-font-text:
    -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text',
    'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif;

  --hsb-type-hero: 700 clamp(1.75rem, 3vw, 2.5rem)/1.12 var(--hsb-font-display);
  --hsb-track-hero: -0.028em;
  --hsb-type-card-lg: 600 1.125rem/1.28 var(--hsb-font-display);
  --hsb-track-card-lg: -0.02em;
  --hsb-type-card-title: 600 0.9375rem/1.35 var(--hsb-font-text);
  --hsb-track-card-title: -0.012em;
  --hsb-type-body: 400 0.875rem/1.55 var(--hsb-font-text);
  --hsb-track-body: 0em;
  --hsb-type-meta: 400 0.8125rem/1.4 var(--hsb-font-text);
  --hsb-track-meta: 0.005em;
  --hsb-type-eyebrow: 600 0.6875rem/1.25 var(--hsb-font-text);
  --hsb-track-eyebrow: 0.06em;

  --hsb-ink-1: #f5f3fb;
  --hsb-ink-2: #a9a3c4;
  --hsb-ink-3: #938cbe;
  --hsb-ink-4: rgb(180 174 216 / 28%);

  --hsb-spring-smooth: cubic-bezier(0.22, 1, 0.36, 1);
  --hsb-spring-snappy: linear(
    0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%,
    1.017, 1.041, 1.038 24.4%, 1.014 31.1%, 1.002 38.6%, 1
  );
  --hsb-spring-bouncy: linear(
    0, 0.004, 0.016, 0.035, 0.063, 0.098, 0.141 13.6%, 0.25, 0.391, 0.563, 0.765,
    1, 0.891 40.9%, 0.848, 0.813, 0.785, 0.766, 0.754, 0.75, 0.754, 0.766, 0.785,
    0.813, 0.848, 0.891 68.2%, 1 72.7%, 0.973, 0.953, 0.941, 0.938, 0.941, 0.953,
    0.973, 1, 0.988, 0.984, 0.988, 1
  );

  --hsb-dur-hover-in: 160ms;
  --hsb-dur-hover-out: 240ms;
}

.hsb-card-title {
  font: var(--hsb-type-card-title);
  letter-spacing: var(--hsb-track-card-title);
  color: var(--hsb-ink-1);
  text-wrap: balance;
}

.hsb-card-eyebrow {
  font: var(--hsb-type-eyebrow);
  letter-spacing: var(--hsb-track-eyebrow);
  text-transform: uppercase;
  color: var(--hsb-ink-3);
}

.hsb-num {
  font-variant-numeric: tabular-nums;
  font-feature-settings: 'tnum' 1;
}
```

### 7.3 `SurfaceCard` 演进接口建议（向后兼容）

在 [`packages/shared/src/components/ui/motion.tsx`](../../packages/shared/src/components/ui/motion.tsx) 中扩展可选属性，不破坏既有调用点：

```ts
export interface SurfaceCardProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'article';
  variant?: 'solid' | 'bento' | 'glass';
  padding?: 'compact' | 'regular' | 'spacious';
  active?: boolean;
  disableMotion?: boolean;
}
```

### 7.4 分阶段实施路线图与验收门禁

1. **阶段 1 — 底座 Token 与原语（双端共享、零破坏）**
   - 在 `packages/shared/src/styles/motion.css`（及对应 `lazer.css` 入口）合入上述圆角、透明 Fill、光学边缘、双层投影、排版与弹簧 Token。
   - 扩展 `SurfaceCard` 的 `variant` / `padding` 变体，并同步补充 `:root[data-performance-mode='true']` 与 `prefers-reduced-transparency` 降级分支。
2. **阶段 2 — 标杆页面样板验证**
   - 挑选 1–2 个高频浏览页先行接入（如设置页分组卡 + 更新日志卡验证 `solid` 实用卡；首页/活动卡验证 `bento` 光学高光），校准深色对比度与 Hover 粉边克制程度。
   - 桌面端与网页端同步验证 `Segoe UI Variable` / `Microsoft YaHei UI` 与 macOS 字阶观感。
3. **阶段 3 — 全站收敛与浮层精修**
   - 统一 Dialog / Popover / Dropdown / Toast / 顶部与底部导航胶囊为 Liquid Glass 折射边 + `saturate(180%)` + 锚点 `transform-origin` 弹出。
   - 侧边栏选中项胶囊化、滚动边缘渐变融合；数字密集卡片统一补齐 `.hsb-num`（`tabular-nums`）；统一 `lucide-react` 常规 `strokeWidth={1.75}` 与选中态微填充。
4. **每次落地必过门禁**
   - `npm.cmd run verify:shared`
   - `npm.cmd run verify:ui`
   - `npm.cmd run verify:desktop` / `npm.cmd run verify:web`（视改动范围执行双端校验）
   - 实机核对暗色对比度、`.editor-view` 隔离状态及 `data-performance-mode="true"` 降级效果。
