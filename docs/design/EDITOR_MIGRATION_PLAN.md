# EDITOR_MIGRATION_PLAN.md — Web osu! Standard Beatmap Editor 迁移与实施方案

> 版本：2026-10-03（Phase 1 产物；附 2 的五项开放问题已经用户确认并落入正文：云保存暂缓、谱面音频来源=.osz、.osz 导出仅限站内音效库、变速不变调放 v2、不引入外部预览音频/不扩 CSP）
> 依据：当前项目实码全量扫描、`ppy/osu`（lazer master `c834803e`）、`sorangan1/sobe`（v0.9.69-beta）、`ozskul/mosu`、Web 编辑器生态侦察。
> 调研源码留存于 `F:\AI\Kimi Code\Project\_research\{osu,sobe,mosu}`（均为各自许可证下的只读参考，不并入本仓库）。

## 0. 前置说明

- AGENTS.md 旧条款「Edit 编辑器已全部删除，不要复活它」指的是旧版基于本地 Express 时代的 .osz 编辑器代码。**本次是按用户明确要求新建独立的 Editor 模块，不是复活旧代码**；实施开始时同步更新 AGENTS.md 该条目（见附 1）。
- 两个调研纠偏（影响参考方式，不影响目标）：
  - **sobe 不是 Web 项目**：它是 C#/.NET + osu!framework 的桌面编辑器（读写 lazer realm 库）。它的价值在**编辑器语义**（时钟分层、hitsound 事件表、RawLine 定点改写、快捷键表、快照 undo），不能照搬到 Web。
  - **mosu! 是 osu!mania 编辑器**（vanilla TS），不是 std 编辑器；对 slider 曲线零帮助，但音频时钟模型、timing 网格数学、.osz 打包（fflate）是干净的可移植参考。
- 调研中发现与目标栈**完全一致**的参考实现 `None1637/osuMapEditor`（React 19 + Vite 7 + TS + Radix/shadcn，MIT），含无损 .osu 解析器、lazer 移植的 sliderPath、AudioClock、HitSoundScheduler、波形/频谱。它是 AI 生成、0 star 的新项目，**只读参考 + 按文件抽取纯函数模块并补测试，不作为依赖引入**。

---

## A. 当前项目架构

### A.1 技术栈

| 层 | 技术 |
|---|---|
| 前端 | Vite 7 + React 19 + TS + Tailwind 3 + shadcn/ui（Radix）+ zustand + wavesurfer.js 8 + idb |
| 后端 | Cloudflare Worker（`cloud/src/worker.ts`，手写微路由）+ D1（SQLite，20 表）+ R2 + Workers Static Assets |
| 测试 | vitest（node 环境，`tests/`，基线 11 文件 151 测试全绿）+ `cloud/scripts/smoke.mjs`（miniflare 84 断言） |
| 遗留 | `server/`+`scripts/dev.mjs`（Express + node:sqlite，`npm run dev` 默认拉起）；`Sounds/`、`data/`、`publish/` 为旧栈残留 |

### A.2 前端结构

- `src/App.tsx`：**view 状态机**（无路由库），view ∈ `library / community / profile / user / admin`，后四个 lazy import。编辑器将作为第 6 个 view 接入。
- `src/store.ts`（zustand）：view/user、`libraryScope`（`'official'` 或社区库）、communityFiles 缓存、`selectedCategory/Sound`、`playingPath`（试听互斥）、`playRequest`、compareList 等。跨库条目唯一键 `entryKey = baseUrl + '|' + path`。
- `src/pages/LibraryPage.tsx`：CategoryTree（可拖宽侧栏）+ SoundList（无限分页）+ CompareBar。
- **音频管线（编辑器直接复用的核心资产）**：
  - `src/lib/audio/audioCache.ts`：音频 blob 缓存（内存 inflight 去重 + IndexedDB LRU 200 + 降级）。
  - `src/lib/audio/peaksCache.ts`：波形峰缓存（8kHz/4000 桶，IndexedDB LRU，归一化）。
  - `src/lib/audio/audition.ts`：共享 AudioContext 的一次性试听（峰值归一化 + 5ms fade）。
  - `src/lib/officialStable.ts` + `public/samples/official/v2/<normal|soft|drum|…>/`：**45 个 osu!stable 官方音效静态资产，已按 normal/soft/drum 分目录**——这就是编辑器默认 sampleset 数据源，无需新建。

### A.3 后端与数据（编辑器相关的最小集）

- 音频静态路由（支持 Range、长缓存）：`/sounds/*`→R2 `sounds/`；`/sounds-extra/*`→`extra/`；`/community/:id/*`→`community/<id>/`。官方 stable 音效走 Workers Static Assets（`/samples/official/v2/…`）。
- 数据 API：`/api/sounds`、`/api/tree`、`/api/search`、`/api/libraries*`（含 detail/file/download/versions）、`/api/me` 等；鉴权 = cookie `osl_session`（HttpOnly，30 天）。
- D1 20 表（users/sessions/libraries/library_files/favorites/…）；R2 key 约定见调研报告。编辑器云保存若实施，新增表走**纯增量迁移 0003**，不动既有表。

### A.4 已知的坑（实施时绕开）

1. 根 `wrangler.jsonc` 与根 `package.json` 的 `deploy`/`preview` 脚本是危险模板残留，部署只能走 `cloud/` 下带代理的包装脚本。
2. `run_worker_first = true` 不可删（否则 OAuth 回调被 SPA fallback 截胡）。
3. CSP：`media-src 'self' blob:`、`img-src 'self' data: blob: https://a.ppy.sh`——编辑器若引入外部音频/图域名需同步扩 CSP。
4. 换绑 `soundbox.eu.org` 任务进行中（eu.org 审核未过，已确认权威 NS 仍 NXDOMAIN），与编辑器开发并行不冲突。

---

## B. 参考项目分析

### B.1 ppy/osu（行为基准，权威语义来源）

关键结论（全部有源码行号背书，详见调研报告）：

- **内部模型简化机会**：lazer 编辑器内部只保留 TimingPoint（红线）+ EffectPoint（kiai）为全局控制点，SV 与样本 bank/volume/customIndex 已**烘焙到物件级**，导出 .osu 时再折叠回绿线/样本行。Web 重实现可选这条更简单的路（见 G 节决策）。
- **.osu 解析容错语义**：逐行 try/catch 坏行丢弃、Metadata 区不剥 `//` 注释、超界数值（>131072）抛异常被吞、版本 <5 全部时间 +24ms、坐标 clamp [0,512]（含 y）、`length=0` 视为缺省、末两点重合不延长、零长度滑条清 repeats。
- **公式（必须照搬，常量精确）**：
  - AR：`TimePreempt = (int)DifficultyRange(AR, 1800, 1200, 450)`；`TimeFadeIn = 400·min(1, Preempt/450)`。
  - CS：`scale = (1 − 0.7·(CS−5)/5) / 2 × 1.00041`，`radius = 64 × scale`（CS5 ≈ 32.0px）。
  - OD：`window = floor(DifficultyRange(OD, range)) − 0.5`（300/100/50 的 range 分别为 (80,50,20)/(140,100,60)/(200,150,100)，miss 恒 400）。
  - 滑条：`Velocity = 100 × SliderMultiplier / adjustedBeatLength`（SV clamp 0.1–10 走 float 精度路径）；`TickDistance = Velocity × beatLength / TickRate`；tick 距端点 `velocity×10px` 内不生成；legacy last tick = `max(Start+Duration/2, End−36)`。
  - 堆叠：`STACK_DISTANCE=3`；窗口 = `(int)TimePreempt × StackLeniency`；偏移 = `StackHeight × scale × −6.4`（两轴同值）；新算法（v≥6）圈用 EndTime 差、滑条用 StartTime 差 + 尾端距离、存在「负堆叠」下压；v<6 走旧算法；spinner 不参与。
- **Undo**：快照 = 整图编码后的 .osu 文本（上限 50），恢复时行级 diff 保留物件引用。
- **编辑器行为**：拍细分 {1,2,3,4,5,6,7,8,9,12,16} 及配色；Timeline 可见范围 500–10000ms、默认 6000ms；波形 20ms 视觉左移惯例；放置时 ±2ms 内替换已有物件；滑条长度吸附向下取整（`FindSnappedDistance`）；播放中方向 seek 多跳一点；break 自动生成规则（空隙 ≥1300ms、`end = next.Start − preempt`、<650ms 不放）。

### B.2 sobe（编辑器交互语义参考，C# 桌面）

- **时钟三层分离**：原始音频时钟 → 插值时钟 → 视觉时钟（音偏移只作用视觉层）。
- **hitsound 事件表 + 播放头推进**：编辑后重建按时间排序的事件表，游标推进播放；seek 后重同步；循环声道（sliderslide/spinnerspin）每帧从播放头重算，seek 安全。
- **RawLine 定点改写**：模型 record 保留原始行文本，编辑操作外科手术式改行——.osu 无损往返的关键技巧。
- **快照 undo**：三份 list 全量拷贝，拖拽 Begin/End 折叠为一步；反例：栈无上限（我们要加）。
- **全部动画按绝对时间求值**（`f(currentTime)` 纯函数），seek/倒带天然正确——渲染层核心原则。
- **虚拟化**：轻量记录全量 + 二分定位 + 只实例化可见窗口 ±半屏。
- 快捷键全表可直接参考（见 J/K 节）。
- 缺口（我们需自建）：无波形、undo 无界、timing 编辑是模态列表而非时间线内编辑。

### B.3 mosu!（Web 工程做法参考，mania）

- **音频时钟为唯一事实源**：`positionMs() = startOffset + (ctx.currentTime − startCtxTime) × rate`；每次 play/seek 重建一次性 source；rAF 只采样时钟不累积。
- `decodeAudioData` 前先 `slice(0)` 复制防 detach；单例 AudioContext；手势后 resume。
- `timing.ts` 网格/吸附数学模式无关可直接搬；`osz.ts`（fflate 打解包、文件名净化）可直接搬。
- 指针交互状态机（place/move/resize/box + 6px 拖拽阈值 + pointer capture）干净可套。
- undo 用 `structuredClone` 快照（200 步）——std 大图太重，我们不采用，改 command 模式。

### B.4 生态对比（.osu 库选型依据）

| 项目 | 栈 | 结论 |
|---|---|---|
| None1637/osuMapEditor | React19+Vite+TS+shadcn（同栈），MIT | **同栈最全参考**：无损 parser（rawSections/extraLines）、sliderPath（lazer 移植）、AudioClock（亚毫秒相位跟踪）、HitSoundScheduler（lookahead 排程）、waveformData。按文件抽取纯函数 + 补测试，不整体依赖 |
| minetoblend/osucad | 自研 TS 版 osu!framework + PixiJS | 最成熟 Web std 编辑器，架构重，**只作算法规范出处**（SliderPath/SliderEventGenerator） |
| kionell/osu-parsers (npm) | TS | 能 decode+encode 但**非无损**（丢注释/未知键/字段顺序），不做主解析器；可作旁路校验 |
| Francesco149/ojsama | JS，停更 | 无 encoder，不采用 |
| signalsmith-stretch (npm) | WASM/AudioWorklet | 变速不变调方案（Phase 5 后期接入） |
| fflate | 零依赖 | .osz 打解包选用（替代 jszip 于编辑器内） |

---

## C. 可以复用的思路

| 来源 | 思路 | 用在哪 |
|---|---|---|
| 本项目 | `audioCache.ts` blob 缓存、`audition.ts` 共享 AudioContext、`officialStable.ts` 45 个官方音效（normal/soft/drum 目录） | 编辑器音频缓存、试听、默认 sampleset |
| ppy/osu | 全部公式（AR/CS/OD/滑速/tick/堆叠/星等展示）、解析容错语义、拍细分配色、break 自动生成、放置替换规则 | 内核 `editor/core` |
| ppy/osu | 「物件级 SV/样本 + 导出时折叠回绿线」模型 | G 节数据模型（备选，见决策） |
| sobe | 时钟三层分离、hitsound 事件表+游标、绝对时间渲染、RawLine 定点改写、拖拽折叠 undo、可见窗口虚拟化、快捷键表 | audio/hitsound/renderer/history/input |
| mosu | AudioContext 主时钟、防 detach、timing 网格数学、fflate .osz、指针状态机 | audio/timeline/import |
| osuMapEditor | 无损 parser 结构（rawSections/extraLines/raw 字段回填）、sliderPath TS 移植、AudioClock 相位跟踪、HitSoundScheduler lookahead、波形 1ms peaks | import/objects/audio |
| osucad | SliderPath/SliderEventGenerator 交叉验证 | objects 单测对照 |

## D. 必须重新实现的部分

1. **全部渲染**（Playfield/Timeline 的 Canvas 实现）——三个参考项目的渲染层分别是 osu!framework GPU 场景树（ppy/osu、sobe）和垂直下落式（mosu），无一可直接用于「React 应用内的水平时间轴 + std 4:3 playfield」。
2. **编辑器内核与 React 的状态桥**（编辑器内核为纯 TS 命令模型，React 只做外壳与面板）。
3. **无损 .osu 解析/序列化**（自研，设计照搬 osuMapEditor 的结构，代码我们自己写并配 round-trip 测试）。
4. **Sound Library 联动层**（现有音效库数据模型 → 编辑器 sampleset/自定义 sample 解析器）——全新，任何参考项目都没有。
5. ~~云保存~~：**已确认暂缓**（用户决策），本期不做 D1/R2/Worker 改动。
6. **移动端适配**：本期不做，桌面优先（明确列入不支持清单）。

---

## E. Editor 模块架构

### E.1 总原则

- 编辑器内核为**纯 TypeScript、零 React 依赖**的状态机（可在 node 下跑 vitest）；React 层只做面板/外壳，通过订阅内核事件刷新。这是「不把所有逻辑塞进一个巨大组件」的结构性保证。
- 渲染走 Canvas 2D（Playfield 与 Timeline 各一个 canvas，rAF 驱动），**React 组件数与物件数无关**（5000 物件也是 2 个 canvas）。
- 目录落在 `src/editor/`，与现有 `src/pages`、`src/components` 平级；测试落 `tests/editor/`。

### E.2 目录结构

```
src/editor/
├── EditorCore.ts          # 内核总装：持有 beatmap/history/audio/selection，对外发事件
├── EditorView.tsx         # React 外壳：布局（工具栏/音效面板/Playfield/Timeline）
├── core/
│   ├── difficulty.ts      # AR/CS/OD/HP 公式（ppy 精确常量）
│   ├── stacking.ts        # 新/旧堆叠算法（逐行语义移植）
│   ├── snap.ts            # 拍吸附/距离吸附/网格
│   └── combo.ts           # combo 编号与颜色（NewCombo/ComboOffset 规则）
├── beatmap/
│   ├── types.ts           # G 节全部数据结构
│   ├── editorBeatmap.ts   # 可变谱面模型：增删改物件/控制点，维护派生缓存
│   ├── controlPoints.ts   # 红/绿线统一模型 + 二分查询 + 派生（SV/kiai/meter）
│   └── breaks.ts          # break 自动生成（ppy 规则）
├── timing/                # 并入 beatmap/controlPoints.ts（不单列目录）
├── objects/
│   ├── hitObject.ts       # Circle/Slider/Spinner 模型与 endTime/duration
│   ├── sliderPath.ts      # 控制点段划分 + L/P/B/C 细分（PathApproximator 移植）
│   └── sliderEvents.ts    # tick/repeat/尾 tick 事件生成（SliderEventGenerator 移植）
├── playfield/
│   ├── PlayfieldCanvas.ts # canvas 生命周期、DPR、512×384 坐标系映射
│   ├── objectRenderer.ts  # circle/slider/spinner 绘制（绝对时间求值）
│   ├── sliderBody.ts      # 滑条体光栅化（离屏缓存）
│   └── interaction.ts     # 点选/框选/拖动/放置（指针状态机）
├── timeline/
│   ├── TimelineCanvas.ts  # 横向时间轴 canvas
│   ├── viewport.ts        # time↔px 映射、缩放、滚动、播放头居中
│   ├── grid.ts            # 拍/小节网格（divisor 配色）
│   └── lanes.ts           # 物件行/红绿线行/kiai-break 带/波形层
├── audio/
│   ├── audioClock.ts      # AudioContext 主时钟（相位跟踪，可注入时间源便于单测）
│   ├── trackPlayer.ts     # 歌曲播放/暂停/seek/变速/音量
│   ├── sampleCache.ts     # AudioBuffer 解码缓存（key = 音效 URL/entryKey）
│   └── waveform.ts        # 1ms peaks 预计算 + 视口聚合
├── hitsound/
│   ├── eventTable.ts      # 物件 → hitsound 事件表（重建+防抖）
│   ├── scheduler.ts       # lookahead 排程播放、seek 静音、voice 上限
│   └── sampleResolver.ts  # (bank, name, index, customRef) → URL（联动 F）
├── samples/               # 并入 hitsound/sampleResolver.ts + lib/sounds 服务
├── renderer/              # 并入 playfield/ + timeline/（共用 canvas 工具在 core/canvas.ts）
├── input/
│   ├── shortcuts.ts       # 快捷键表（M 节）
│   └── tools.ts           # select/circle/slider/spinner 工具状态机
├── history/
│   ├── commands.ts        # 命令定义（M 节清单）
│   └── history.ts         # undo/redo 栈、事务（拖拽折叠）、容量上限
├── import/
│   ├── osuParser.ts       # 无损 .osu 解析（rawSections/extraLines/raw 字段）
│   ├── oszImport.ts       # fflate 解包 → .osu/音频/图/样本 分发
│   └── sampleMatch.ts     # 文件名 → 音效库条目的回配（best effort + 用户确认）
├── export/
│   ├── osuWriter.ts       # .osu 序列化（保真回填 raw）
│   └── oszExport.ts       # fflate 打包（音频 + 背景 + 引用音效）
└── persistence/
    ├── projectFile.ts     # 编辑器工程 JSON 格式（含 entryKey 映射侧车）
    └── localStore.ts      # IndexedDB 工程存取（idb，复用现有依赖）
```

（目录按用户建议 15 项落位；`timing`/`samples`/`renderer` 的职责分别并入 `beatmap/`、`hitsound/`、`playfield|timeline`，避免过碎——此处是对用户建议结构的合理解耦，功能一项不少。）

### E.3 与现有代码的边界

编辑器作为第 6 个 view 接入 App.tsx；内核不 import 任何现有 UI 组件；联动只经过 `src/lib/sounds/` 服务层（F 节）。对现有文件的修改点全部列于附 1。

---

## F. Sound Library 联动架构

### F.1 共享服务（满足「共享状态，禁止复制数据」）

新建 `src/lib/sounds/soundLibraryService.ts`（薄封装，不复制数据）：

```
SoundLibraryService
├── 数据源：现有 /api/sounds、/api/tree、/api/libraries/:id（含 files）——与 LibraryPage 同 API
├── 缓存：复用 store.ts 的 communityFiles 缓存 + audioCache.ts blob 缓存
├── 订阅：基于 zustand 现有 store；音效库增删改 → store 更新 → 编辑器订阅方即时可见
└── 消费方：LibraryPage（现状不变）＋ Editor（新增）
```

音效库页面本身**不改数据流**，编辑器只是同一 store/缓存的第二个订阅者；用户在库页面上传/删除音效后，编辑器内引用同一 entryKey 的地方立即反映（删除时显示「缺失」标记并允许重绑定）。

### F.2 sampleset 映射

编辑器 sampleset（normal/soft/drum）的默认音源 = 现有官方 stable 静态资产：

| bank | 目录（现有） | 文件（现有 45 个清单内） |
|---|---|---|
| normal | `/samples/official/v2/normal/` | hitnormal/hitwhistle/hitfinish/hitclap/slidertick/sliderslide… |
| soft | `/samples/official/v2/soft/` | 同上 |
| drum | `/samples/official/v2/drum/` | 同上 |

`sampleResolver.resolve(bank, name, index, customRef)`：

1. `customRef`（entryKey 引用）优先 → 该条目真实 URL（`/sounds/…`、`/community/:id/…` 或静态资产）；
2. `index ≥ 2` → 谱面自定义样本槽（见 F.3）；
3. 否则 → 官方 stable `/{bank}-{name}.wav`（或清单内实际扩展名，以 `officialStable.ts` 清单为准）。

未来可扩展「整库作为一个 bank」（把某个社区库目录映射为 soft 全覆盖），列为可选增强，不在首版。

### F.3 自定义 sample（Custom Sample）

- 绑定：在编辑器音效面板从音效库选中条目 → 写入物件的 `sampleRef = { kind:'library', entryKey }`（**只存引用，不复制音频**）。
- 谱面级样本槽：谱面可登记最多 N 个自定义样本（slot = index 2..N），每个槽指向一个 entryKey；物件用 `customIndex` 引用槽。与 .osu 的 custom sample index 语义对齐。
- 试听：选中/修改 sampleset、addition、custom sample 时立即经 `sampleCache`（AudioBuffer 解码缓存）播放——数据来自音效库真实音频，零复制。
- 缺失处理：entryKey 目标被删 → 物件标记缺失（红色角标），播放回退默认 bank，导出时警告清单。

### F.4 导出时的音效映射

- 导 `.osu`：hitSample `filename` 字段写净化后的文件名；`entryKey→filename` 映射存于编辑器工程文件（侧车），.osu 本身不含 entryKey（保持标准格式）。
- 导 `.osz`：按映射表抓取引用音频（走 `audioCache` 的 getAudioBlob）→ 净化文件名后放入包内。**权限约束（用户已确认）：仅允许打包本项目音效库内的条目**——能绑定即允许打包（绑定来源本来就只能是站内音效库：官方库 + 站内社区库），不允许混入任何站外文件。导入工程自带的「内嵌样本」不属于音效库，导出时单独列出提示：可先在音效库建库上传后再绑定，否则该项不随包导出（被跳过条目在导出清单中明示，不静默）。
- 反向（导入 .osu/.osz）：`sampleMatch.ts` 按文件名在音效库中 best-effort 回配，匹配不到则列清单由用户一键绑定或保留为「内嵌样本」（随 .osz 带入的样本文件存 IndexedDB 工程内）。

---

## G. 数据结构

### G.1 决策：采用「.osu 行忠实模型 + 派生缓存层」

两个候选：ppy/osu 的「物件级 SV/样本」模型，或 stable 的「红绿线行」模型。**选用后者**，理由：与 .osu 文件一一对应（无损往返简单）；timing 编辑 UI 直接映射行；绿线本就是用户心智模型。派生层（`controlPoints.ts`）负责把行折叠成查询结构（TimingPointAt / SvAt / KiaiAt / SamplePointAt，二分 + 缓存），播放与渲染只读派生层。lazer 模型作为已知备选记录在案，不采用。

### G.2 核心类型（TS 草图）

```ts
// beatmap/types.ts
type SampleSetName = 'normal' | 'soft' | 'drum';

interface TimingPointRow {          // 与 .osu [TimingPoints] 行一一对应
  time: number;                     // ms（可为小数）
  beatLength: number;               // >0 红线；<0 绿线（SV = -100/beatLength）
  meter: number;                    // 拍号分子
  sampleSet: SampleSetName;
  sampleIndex: number;              // 0=默认，≥2 自定义槽
  volume: number;                   // 0=继承
  uninherited: boolean;             // true=红线
  effects: number;                  // bit0=kiai, bit3=omitFirstBarLine
}

interface HitSample {               // 物件尾部 hitSample（normalSet:additionSet:index:volume:filename）
  normalSet: SampleSetName; additionSet: SampleSetName;
  customIndex: number; volume: number;
  sampleRef?: SampleRef;            // 编辑器扩展：音效库引用（不入 .osu，入工程文件）
  rawFilename?: string;             // .osu 往返用
}
interface SampleRef { kind: 'library'; entryKey: string }  // entryKey = baseUrl + '|' + path

interface HitSoundFlags { whistle: boolean; finish: boolean; clap: boolean } // normal 恒在（叠层）

interface HitCircle extends BaseObject { kind: 'circle' }
interface Slider extends BaseObject {
  kind: 'slider';
  curvePoints: PathPoint[];         // {x, y, type?: 'L'|'B'|'P'|'C'} type 缺省=延续（红锚点语义）
  spanCount: number;                // = .osu repeat 字段原值（解析/序列化无换算）
  pixelLength: number | null;       // 0/缺省 = null（ExpectedDistance 语义）
  edgeSounds: HitSoundFlags[];      // 逐节点（spanCount+1 项）
  edgeSets: { normalSet: SampleSetName; additionSet: SampleSetName }[];
}
interface Spinner extends BaseObject { kind: 'spinner'; endTime: number }

interface BaseObject {
  id: string;                       // 编辑器内部 id（选择/undo 用）
  x: number; y: number;             // osu!px，clamp [0,512]（含 y，复刻 stable）
  time: number;
  newCombo: boolean; comboOffset: number;   // (type>>4)&7，仅 newCombo 时生效
  hitSound: HitSoundFlags;
  hitSample: HitSample;             // 物件级
}

interface EditorBeatmapData {
  general: { audioFilename: string; audioLeadIn: number; previewTime: number;
             sampleSet: SampleSetName; stackLeniency: number; /* …其余字段原样保留 */ };
  editor: { bookmarks: number[]; distanceSpacing: number; beatDivisor: number;
            gridSize: number; timelineZoom: number };
  metadata: { title: string; titleUnicode: string; artist: string; artistUnicode: string;
              creator: string; version: string; source: string; tags: string;
              beatmapId: number; beatmapSetId: number };
  difficulty: { hp: number; cs: number; od: number; ar: number;   // ar 缺省=od（解析语义）
                sliderMultiplier: number; sliderTickRate: number };
  timingPoints: TimingPointRow[];
  hitObjects: HitObject[];
  colours: { combo: [number,number,number][]; custom: Record<string,string> };
  events: { background?: string; video?: string; breaks: {start:number; end:number}[] };
  customSamples: (SampleRef | null)[];   // index 槽位（编辑器扩展）
  raw: RawPreservation;             // 见 H.1
}
```

派生缓存（`editorBeatmap.ts` 维护，编辑后失效重算）：按时间排序索引、combo 信息（编号/颜色/`LastInCombo`）、堆叠结果（`stackHeight` 存物件旁路表）、每物件滑条几何（折线 + 长度表）、hitsound 事件表、break 合并视图。

---

## H. `.osu` / `.osz` 处理方案

### H.1 无损 .osu 解析/序列化（自研）

照搬 osuMapEditor 已验证的结构（我们自己实现 + 测试）：

- `RawPreservation`：`rawSections`（未建模 section 的原始文本行，如 storyboard 的 Events 子行、未知 section）+ `extraLines`（已建模 section 中的未知键/注释/空位）+ 物件级 `raw` 字段（hitSample 尾串、edgeSounds/edgeSets 原串）。
- 序列化：已建模内容从模型生成 + raw 原样回填；目标：**parse → serialize → parse 深度相等**，对未建模内容字节级一致。
- 解析语义复刻 ppy/osu §B.1 列出的全部容错与 clamp 规则（逐行 try/catch 在 TS 中等价实现为「坏行收集为 warning，不中断」；warnings 在导入后弹窗列出，不静默）。
- 导出版本：写 `osu file format v14`（stable 兼容），**不**使用 v128 扩展（无 B{degree}、无混合段、坐标整数化）。
- 测试：fixtures（手写最小集 + 真实谱面文本样例）做 round-trip；用 osu-parsers 解析我们的导出做旁路对照。

### H.2 .osz 导入

浏览器端 fflate 解包（Worker 线程，避免卡 UI）。**谱面音频的唯一来源 = .osz 导入**（用户已确认：不提供独立音频文件选择器；新建谱面 = 选择本地 .osz 提取音频与谱面，或在已导入工程上新建难度并共用音频）：

1. 枚举 `.osu`（多难度 → 用户选择其一，其余可继续导入为独立工程）；
2. 音频（`AudioFilename`）→ 工程音频（IndexedDB）；
3. 背景图 → 工程资源（IndexedDB，仅显示用）；
4. 样本文件 → `sampleMatch` 回配音效库，未匹配的存为工程内嵌样本；
5. storyboard（.osb/Events sprite 行）→ **保留 raw 不渲染**，明确列入「不支持清单」；
6. 视频 → 保留引用不播放（不支持清单）。

**明确不支持（首版，导入时向用户列出而非静默）**：storyboard 渲染、视频播放、taiko/ctb/mania 模式物件（导入即提示并拒绝非 std 图）、皮肤文件（skin.ini/osk）。

### H.3 .osz 导出

fflate 打包：`.osu` + 音频 + 背景 + F.4 约束下的引用音效（工程内嵌样本不随包导出，导出清单明示跳过项）。文件名净化规则照搬 mosu `osz.ts`。

---

## I. 音频播放方案

- **主时钟**：单例 AudioContext；`positionMs = anchorOffset + (ctx.currentTime − anchorCtx) × rate`；play/seek/rate 变更 = 停旧 source、新建 `AudioBufferSourceNode.start(0, offset)` 并重锚。永不累加 rAF。
- **精度**：v1 用 `ctx.currentTime`（对 60fps UI 足够）；Phase 5 后期视实测引入 osuMapEditor 式相位 EMA 跟踪（亚毫秒）与 `outputLatency` 补偿。
- **变速**：v1 `playbackRate`（变调，实现简单）；v2 接 signalsmith-stretch（变速不变调，worklet 失败回退 v1）。
- **音量/静音**：GainNode；`AudioLeadIn` 与预览点语义复刻。
- **波形**：全曲一次性 1ms 桶 min/max peaks（分块算，避免长任务；可入 Web Worker）；Timeline 主波形按视口从 peaks 聚合；概览条直接低分辨率绘制。歌曲 blob 经 `audioCache` 同款 IndexedDB 缓存（编辑器自有命名空间，避免与库试听互踢 LRU）。
- **工程细节**：decode 前复制 ArrayBuffer；rAF 循环 try/catch；编辑操作不重建 audio graph；组件卸载释放 source。
- **与音效库试听互斥**：编辑器打开/播放时，将全局 `playingPath` 清空（库试听让位），避免双声源。

## J. Timeline 方案

- **渲染**：独立 Canvas 2D，水平时间轴；层序：波形 → break/kiai 带 → 拍/小节网格 → 红绿线标记 → 物件（圈点/滑条条/转盘段）→ 选区 → 播放头。
- **播放头**：**固定居中**（内容随时间平移，`contentX = width/2 − time×pxPerMs`）；拖动播放头 = scrub（暂停时钟、hitsound 静音）。
- **滚轮行为（按需求硬性规定）**：滚轮 = 横向滚动；**Ctrl+滚轮 = 缩放**；另提供工具栏缩放控件（±与滑杆）。缩放锚点 = 鼠标位置；范围对齐 lazer（可见 500–10000ms，默认 6000ms），缩放值持久化到 `editor.timelineZoom`。
- **网格**：按当前红线分段生成 beat/measure 线；divisor 配色照搬 lazer（1 白、2 红、4 蓝、8 黄、16 紫红、3 紫、6/12 暗黄、5/7/9 绿）；红线=meter 变化处分小节。
- **红绿线显示**：红色（uninherited）与绿色（inherited/SV）不同颜色标记 + 点击弹编辑（BPM/SV/meter/kiai/volume/sampleset），删除/新增红线绿线有独立入口（含快捷键）。
- **虚拟化**：物件/网格/标记均按可见时间窗二分取子集绘制；全量数据为轻量记录。
- **交互**：空白拖=框选（与 Playfield 选择联动）；拖物件=改时间（吸附 divisor）；拖滑条尾=改 spanCount；Shift+拖尾=调 SV（写绿线）；右键=删除；书签（Ctrl+B）与跳转。
- **概览条**（Timeline 上方窄条）：全曲波形 + 密度 + preview 点 + break/kiai，点击 seek。

## K. Playfield 方案

- **坐标系**：512×384 osu!px，等比缩放居中适配容器；DPR 感知；物件位置 clamp 到 playfield（含 y≤384 的编辑器约束；解析时容忍 [0,512] 的 y 再提示修正）。
- **渲染**：Canvas 2D 单画布全量重绘（60fps），**物件状态 = `f(currentTime)` 纯函数**（sobe/ppy 的绝对时间原则）：approach circle（4×→1×，按 preempt 插值）、fade-in/out（TimeFadeIn）、击打后淡出动画、combo 数字、stacking 偏移、slider body（离屏缓存光栅化，物件编辑时失效）、slider ball、follow circle、**尾端/折返点反向箭头（旋转三角形，非圆圈）**、tick 点、spinner（圆盘 + 进度弧）。
- **绘制窗口**：仅绘制 `[currentTime − fadeout后, currentTime + preempt]` 内物件（二分取窗）。
- **难度应用**：CS→半径（精确公式）、AR→preempt/fade、OD→判定窗显示（设置面板与试玩提示用）、HP→（仅元数据，首版无 drain 模拟）。
- **Stacking**：完整移植 ppy/osu 新算法（v≥6）与旧算法（v<6 导入图），含负堆叠与滑条尾端判定；编辑触发的局部重算（变更范围参数化）。StackLeniency 从 General 读取。
- **放置/编辑**：工具 1/2/3/4（选择/圈/滑条/转盘）；圈=单击放（ghost 预览）；滑条=连点锚、双击/重复点=红锚、右键收尾、长度吸附向下取整；转盘=点开始再点结束；选择支持点选/Ctrl 加选/框选/拖动（网格吸附优先、磁性吸附 6.4px 次优）、Ctrl+方向键 1px 微调、整体 clamp 回 playfield。
- **皮肤**：首版程序化绘制（白圈 +  overlay + 数字 + approach），纹理皮肤列为后续增强。

## L. Hitsound 系统

- **事件表**：`eventTable.ts` 从物件生成 `[{time, samples[], volume}]`（圈=头部、转盘=结束、滑条=每节点+每 tick；tick 音 = 本体 hitnormal 改名 slidertick；规则复刻 ppy `PopulateNodeSamples`）；编辑后防抖重建（sobe 模式）。
- **调度**：`scheduler.ts` 播放中每帧把未来 ~250ms 窗口内事件 `source.start(ctxTime)` 排程（采样级）；seek/暂停中静音；voice 上限防连打爆音。
- **解析**：`sampleResolver`（F.2）把 (bank, name, index, ref) → URL → `sampleCache` 解码为 AudioBuffer（解码一次，触发仅建 source）。
- **编辑**：选中物件后可设 sampleset（normal/soft/drum）、addition（whistle/finish/clap 位）、custom sample（F.3）、volume；滑条节点级（edge sounds/edge sets）编辑在滑条选中面板；修改即试听（真实库音频）；支持复制/粘贴 hitsound（含节点级）。
- **新物件默认值**：继承上一物件 bank/volume（ppy `PlacementStateManager` 行为）。

## M. Undo / Redo

**Command 模式 + 事务**（不用 structuredClone 全量快照——5000 物件 × 200 步内存不可接受；也不用 lazer 的文本快照 diff——TS 对象模型下命令更省、更精确）：

- 命令接口：`{ do(model): void; undo(model): void; label: string }`，命令自带逆数据（删除命令携带被删物件深拷贝；移动命令携带前后坐标）。
- **事务**：拖拽类操作 `begin()`/`end()` 折叠为一步（拖动中只改模型不入栈，松手校验实际变化后入栈）。
- 容量上限 100 步，超出丢最旧；`dirty` 标记驱动保存提醒与 beforeunload。
- **必须入栈的操作**（需求清单全覆盖）：CreateObject、DeleteObject(s)、MoveObject(s)、ChangeTime、ChangeSliderCurve/Span/Length、ChangeTimingPoint（增/删/改红绿线）、ChangeSampleset、ChangeAddition、ChangeCustomSample、ChangeVolume、Paste、Duplicate、NewCombo 切换、元数据/难度修改（SongSetup 面板）。
- 快捷键：Ctrl+Z / Ctrl+Y（+Ctrl+Shift+Z 别名）。

## N. 性能风险

| 风险 | 量级 | 对策 |
|---|---|---|
| 5000+ 物件渲染 | 每帧全绘会掉帧 | 时间窗二分裁剪 + canvas 单图重绘；滑条 body 离屏缓存；预算：可见窗通常 <200 物件 |
| 滑条几何重算 | 编辑频繁触发 | 按物件缓存（编辑失效）；细分算法本身 O(点×细分度)，单条 <1ms |
| 堆叠全量重算 | O(n²) 风险 | 复刻 ppy 的**局部重算**（传变更范围）；全量仅在导入/难度变更时 |
| 事件表重建 | 每次编辑 | 防抖 150ms + 增量（后续优化项） |
| 音频解码内存 | 3 分钟 stereo float32 ≈ 60MB | 全曲只解码一次；peaks 用完后保留（小）；多工程切换时释放 |
| 音效库联动网络 | 试听风暴 | `sampleCache` AudioBuffer 缓存 + `audioCache` blob LRU 复用；inflight 去重已有 |
| Timeline 重绘 | 缩放/滚动高频 | 全 canvas；网格/物件按窗取；波形从 1ms peaks 聚合（O(像素)） |
| React 渲染 | 大状态树 | 内核在 React 外；面板只订阅必要切片；物件不进 React |
| IndexedDB 抖动 | 自动保存 | 600ms 防抖 + beforeunload 兜底（mosu 模式） |

**验收基准**：5000 物件谱面在常见办公机上，播放+拖动时间轴保持 ≥50fps（Chrome DevTools 实测）；连续试听 50 个音效无解码重复请求。

## O. 实施阶段

每个 Phase 的门槛：`npx vitest run` 全绿 + `npm run build` 通过 + 浏览器实测（Console/Network/Performance 无异常）。全程不动既有音效库功能。

| Phase | 内容 | 交付物 / 验收 |
|---|---|---|
| 1 ✅ | 项目 + 参考调研 | 本文档 |
| 2 | Editor Core：`beatmap/types.ts`、`controlPoints.ts`（含二分查询/SV/kiai 派生）、`hitObject.ts`、`history/`（命令+事务）、`difficulty.ts` 公式 | 单测：公式常量、控制点查询、undo/redo 全操作 |
| 3 | Playfield：canvas 坐标系、circle/slider/spinner 绘制、`sliderPath.ts`+`sliderEvents.ts`（含 tick/折返）、stacking 移植、CS/AR/OD 应用 | 单测：slider 几何对照 ppy 语义、stacking fixtures；浏览器目测对照 stable 行为 |
| 4 | Timeline：viewport/滚动/缩放（滚轮=滚动、Ctrl=缩放）、播放头居中、网格、红绿线标记、物件行、框选联动 | 浏览器实测 5000 物件流畅 |
| 5 | Audio：audioClock、trackPlayer（play/pause/stop/seek/loop/volume/rate）、波形（1ms peaks）、三端（Playhead/Timeline/Playfield）同步 | 实测 seek 精度与同步；变速 v1 |
| 6 | Hitsound：eventTable、scheduler、sampleResolver（官方 stable 三 bank 先行）、面板编辑（sampleset/addition/volume）、即时试听 | 单测事件表；浏览器实测 hitsound 对齐 |
| 7 | Sound Library 集成：`soundLibraryService`、编辑器音效面板（搜索/分类/条目复用库数据）、custom sample 绑定与缺失处理、库变更即时生效 | 实测：库页面上传 → 编辑器立即可选 |
| 8 | .osu import/export：无损 parser/writer + raw 回填 + warnings UI | round-trip 测试（含真实谱面 fixture） |
| 9 | .osz import（fflate、分难度选择、样本回配）+ .osz 导出（F.4 权限约束） | 实测真实 .osz 进出 |
| 10 | 完整测试：全量 vitest、`cloud` 冒烟不受影响、浏览器全流程（登录→导入 .osz→编辑→试听→保存→导出）、性能基准（N 节） | 测试报告更新 |

> **云保存已确认暂缓（用户决策）**：本期无 Phase 11——不动 D1/R2/Worker，编辑器为纯前端 + 既有只读 API 消费方，工程存取只走 IndexedDB + 文件导入导出。

---

## 附 1. 对现有代码的修改清单（Phase 2 起逐步执行，执行前逐项复核）

```text
1) 文件：src/App.tsx
   原功能：view 状态机（library/community/profile/user/admin）
   修改原因：接入编辑器视图
   修改方式：新增 'editor' 分支 + lazy import EditorView
   可能影响：无（纯增量 case）；回归验证既有 5 个 view 切换

2) 文件：src/components/TopBar.tsx
   原功能：顶部导航
   修改原因：编辑器入口
   修改方式：新增「编辑器」按钮（含未登录提示）
   可能影响：导航布局微调；移动端收纳验证

3) 文件：src/store.ts
   原功能：全局 zustand store
   修改原因：编辑器打开时需让库试听静音（playingPath 互斥）
   修改方式：编辑器 mount 时清空 playingPath（只读+一处置空，不改结构）
   可能影响：无结构性变化

4) 文件：AGENTS.md
   原功能：「Edit 已全部删除，不要复活」
   修改原因：用户明确要求新建编辑器
   修改方式：改写为「旧 Edit 已删除；新 Web 编辑器为独立模块 src/editor/，见 EDITOR_MIGRATION_PLAN.md」
   可能影响：无

5) 新增（不动旧文件）：src/editor/**、src/lib/sounds/soundLibraryService.ts、tests/editor/**、
   EDITOR_MIGRATION_PLAN.md（本文件）
```

后端/部署：**本期零改动**（云保存暂缓）。编辑器只消费既有只读 API（`/api/sounds`、`/api/tree`、`/api/libraries*`）与静态音频路由，不新增路由、不动 CSP（用户已确认不需要外部预览音频）。

## 附 2. 用户决策记录（2026-10-03 已确认）

1. **云保存**：暂缓。首版 = 本地 IndexedDB 工程 + .osu/.osz 导入导出。
2. **谱面音频来源**：直接读取 .osz 内的音频（新建谱面走 .osz 导入；不支持独立音频文件选择，不从音效库选歌曲）。
3. **.osz 导出权限**：只允许打包本项目音效库内的音效条目（官方库 + 站内社区库）；工程内嵌样本不随包导出，导出清单明示跳过项。
4. **变速不变调**（signalsmith-stretch）：放 v2，首版用 `playbackRate`。
5. **外部预览音频**（b.ppy.sh）：不需要，CSP 不动。

## 附 3. 参考材料索引

- 调研源码（本机）：`F:\AI\Kimi Code\Project\_research\osu`（ppy/osu sparse）、`_research\sobe`、`_research\mosu`
- 建议补抽参考：`None1637/osuMapEditor`（parser/sliderPath/AudioClock/HitSoundScheduler/waveformData，MIT，抽取需补单测）
- 算法规范交叉验证：`minetoblend/osucad` 的 `packages/ruleset-osu`
- 旁路校验库：npm `osu-parsers`（解析对照）、`rosu-pp-js`（星等显示，可选）
