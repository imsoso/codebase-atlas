# Codebase Atlas MVP 规划

**仓库全景 → 核心模块 → 执行入口 → 源码行号。** 用户第一次打开陌生仓库时，可以沿着这条路径理解代码；观众用 15–30 秒也能看懂同一条路径。这条路径是 v0.1 的交付主线，也是 GitHub README、X 和即刻视频共用的演示。

产品参考 Show HN 的代码地图概念。首版交付本地 CLI 和浏览器里的只读地图，接受本地目录与公开 GitHub Repo URL。默认分析、地图、导览均可在没有模型 API 的环境运行。本地 LLM 或第三方 LLM 摘要仅作为后续可选增强。在线代码编辑、完整 IDE、云端托管、账号和付费墙均排除在 v0.1 范围外。[Show HN 讨论](https://news.ycombinator.com/item?id=50703816)

本文记录 CLI、接口、演示分镜和发布验收目标。

## 1. 技术选型与数据流

| 层 | 推荐 | 取舍 |
| --- | --- | --- |
| 本地 CLI 与服务 | Node.js 22+、TypeScript、npm workspaces。CLI 启动 `127.0.0.1` 随机端口并打开系统浏览器，Vite 构建的页面随 npm 包分发 | 本地目录直接读，远端以 Git 浅拉取固定版本。浏览器打开后即能看到解析阶段。项目依赖、编译插件和脚本均无需执行 |
| AST 与解析 | v0.1 用 TypeScript 6.x 的 JavaScript 版 Compiler API。用 AST 找导入和调用点，用受限编译宿主读取项目内 `tsconfig`、解析别名和 workspace 包，用 TypeChecker 提取导出、解析可确认的调用目标 | 在样本和 fixture 上验证后锁定补丁版本。后续升级时以 Program、TypeChecker 与模块解析的兼容性为准。Tree-sitter 可作为多语言适配器的解析层，模块解析和符号绑定由各语言适配器补齐。[Compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) · [版本与 API 说明](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#typescript-and-embedded-languages) · [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) |
| 布局 | 目录与 workspace 聚类 + `elkjs` 的 ELK Layered。布局在 Node 工作线程运行，按阶段发布 | 用层级和方向展示依赖，固定排序与初始坐标可复现。循环依赖用强连通分量处理，图谱保留原始关系。[ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html) |
| 地图与交互 | PixiJS v8 WebGL + React DOM。Pixi 画地域边界、依赖线、标签和高亮。React 提供搜索、图例、源码侧栏与可键盘操作的导览按钮 | 同一相机控制三个语义层，按视口剔除元素并限制标签密度。源码读取、数据索引和 React 组件更新独立于逐帧相机渲染。[PixiJS 性能指南](https://pixijs.com/8.x/guides/concepts/performance-tips) |

前端引擎的下表是架构推断，真实性能以同仓库、同视口、同路线的采样结果为准。

| 引擎 | 性能与开发成本 | 适合场景 |
| --- | --- | --- |
| React Flow | React DOM 自定义节点 + SVG 边，节点交互和可访问性开发快。高密度场景要测量 DOM 数量、组件重渲染和 SVG 边绘制成本 | 交互重心在节点卡片，可见图规模可控。[性能指南](https://reactflow.dev/learn/advanced-use/performance) |
| PixiJS | WebGL 批处理可见几何与文字。要自行做相机、命中检测、标签避让、裁剪和无障碍替代入口 | 地区边界、地图标签、分层高亮和 15 秒连续运镜。选为 v0.1 主引擎。[性能指南](https://pixijs.com/8.x/guides/concepts/performance-tips) |
| Sigma.js | 面向图的 WebGL 渲染，内置相机与图形交互。模块轮廓、跨层呈现和镜头高亮仍要开发定制图层 | 图形以节点和边为主、聚类样式较简单时可减少渲染端工作。[渲染模型](https://www.sigmajs.org/concepts/rendering/) |

```mermaid
flowchart LR
  local["本地目录"] --> input
  remote["公开 GitHub Repo URL"] --> input
  subgraph node["本机 Node CLI 与工作线程"]
    input["枚举文件或浅拉取固定版本"] --> parser["AST 与依赖解析"]
    input --> diff["可选 Git diff"]
    parser --> graph["GraphSnapshot"]
    diff --> graph
    graph --> layout["分层聚类与稳定坐标"]
    layout --> api["本机 HTTP 与地图分片"]
    input --> source["按已索引位置读取源码"]
    source --> api
  end
  subgraph browser["浏览器"]
    view["视口与语义层筛选"] --> canvas["PixiJS 地图"]
    tour["预设或自动导览"] --> view
    panel["React 源码侧栏"]
  end
  api --> view
  api --> tour
  api --> panel
  canvas -->|"选择符号"| panel
```

输入先确定提交或工作区快照，随后以 `loading → overview-ready → ready` 推进，失败给出可读错误。总览首包提供模块边界、聚合依赖和证据文件的最小索引，用户从总览即可打开聚合边的源码。完整文件图与符号明细按模块或文件请求。同一快照下后到的明细复用首帧世界坐标。图谱缓存以目标代码和分析配置标识，成功的差异另以目标和基线标识。每次运行独立计算比较状态，总览与 `--json` 读取同一份结果。[比较状态与缓存](./development.md#比较状态与缓存)

GitHub 输入只接受公开的 `https://github.com/owner/repo` 仓库链接。扫描遵循忽略规则并跳过构建产物、依赖目录、子模块和符号链接，向用户报告跳过文件和未解析依赖的数量。本机服务在所有路由校验 CLI 发布的 Host，有 Origin 时校验同源。源码接口只接受已索引的快照和文件 ID，返回有界范围。固定提交可生成 GitHub `blob/<sha>/...#Lx` 链接，本地改动使用只读源码侧栏。文件变动后，旧快照的源码请求返回需要刷新，避免误跳行。[本机服务开发契约](./development.md#4-本机-http-服务)

## 2. 核心模块与接口

以下签名定义模块交接的数据形状，所有路径使用仓库相对路径，源码行列从 1 开始。

| 模块 | 接口 | 输入与输出约束 |
| --- | --- | --- |
| 静态解析 | `analyze(input, options): AsyncIterable<AnalysisEvent>` | `input` 是本地目录或 GitHub URL，支持指定 `ref` 和可选 `base`。事件包含进度、诊断和 `GraphSnapshot`。快照有 `schemaVersion`、`snapshotId`、版本信息、路径、符号、依赖和变更数据 |
| 聚类与布局 | `buildLayout(graph, options): Promise<MapLayout>` | 消费结构图谱，产出 `snapshotId`、世界坐标、模块、文件与符号包围盒、层级索引和分片索引。同输入、同设置、同算法版本给出稳定几何。聚合边保留代表证据位置和证据文件索引 |
| 语义缩放 | `project(layout, detail, camera, selection, previousLevel): VisibleScene` | 输入相机、已加载明细、选择状态和前一语义层。输出当帧可见区域、节点、边、标签和命中对象。素材缺失时保持已有层并反馈加载状态。渲染端通过对象 ID 查源码 |
| 漫游动画 | `planTour(graph, layout, preset?): TourPlan`，`sampleTour(plan, elapsedMs, viewport): TourFrame` | `TourPlan` 含相同 `snapshotId`、目标 ID、需要预取的分片、旁白短句和高亮边。`TourFrame` 产出相机位置、缩放和选择状态。播放总长 15 秒，支持暂停、重播和手动打断 |

快照分 `overview` 和 `full` 两个阶段，各自引用的节点与边在该阶段可查；分片以同一 `snapshotId` 和对象 ID 合并。`GraphSnapshot` 的核心字段包括 `modules`、`files`、`symbols`、`edges`、`diagnostics` 与可选的 `changes`。边记录 `id`、`kind`、`fromId`、`toId`、`locations`，位置记录 `fileId`、`startLine`、`startColumn`、`endLine`、`endColumn`，范围结束位置不含在范围内。ID 按模块路径、文件路径和符号限定名生成，同名声明用稳定的声明序号区分，行号作为定位信息。布局、缓存和导览都校验快照版本。`index.ts` 到 `run.ts` 的重导出边可以回查具体导出语句，`Runner` 节点则定位到它自己的声明。

**图谱与边语义。** 文件保存模块归属、相对路径和导出符号 ID。符号保存限定名、种类和声明范围。依赖方向统一为使用方 → 被使用方，区分 `import`、`reexport`、`typeImport` 和 `staticCall`，每条边保留至少一个语句位置。支持静态 ES 导入与重导出、字面量动态导入、字面量 `require()`。可由 TypeChecker 定位到仓库内唯一实现的调用才进入 `staticCall`；动态分派、外部包、缺失依赖和未解析别名保留分类诊断，地图图例写明“静态调用”。

**模块分区与坐标。** 以 workspace 包为优先边界，普通仓库按一级目录归组，根目录文件单独成区。先聚合同类方向边并计数，将循环依赖的强连通分量折叠后做顶层布局，再在固定区域内布置区域文件。跨模块文件边保留，平时只在选中路径时显示。算法输入按稳定 ID 排序，地图保留目录语义且镜头换层时不重排。

**三个缩放层。** 缩放以初始适屏为 `1×`，`1.8×` 和 `4×` 是待实测的切换起点，各加约 10% 回滞，避免临界抖动。选中节点和导览目标优先保留，标签与边按视口和预算裁剪。

| 层 | 画面 | 交互 |
| --- | --- | --- |
| 总览 | 模块边界、名称、少量聚合依赖 | 点击模块，镜头移向模块中心 |
| 文件 | 当前模块的入口、核心文件、所选依赖链。调用边使用独立线型 | 点文件可锁定上下游，也可继续钻入 |
| 符号 | 聚焦文件的关键导出和静态调用，变更标记叠加在文件及命中变更行的符号上 | 点符号打开声明行并高亮。可打开同提交的 GitHub 固定链接 |

Git 变更热区在 v0.1 由 `--base` 与 `--ref` 比较两个提交树，远端输入分别获取目标与基线。热度按新增行和删除行计算。当前文件的新增或修改行与符号声明范围相交时，符号才带变更标记。纯删除通过原文件或重命名映射计入文件级统计。可以使用已有的本地 PR 分支作为 `--ref`。省略 `--base` 显示“未选择比较基线”，已请求但获取失败时显示“变更数据不可用”。比较成功后，总览按扫描范围内的 `changedFileCount` 判断是否显示“无变更”。v0.2 再接 PR URL 与基于 merge base 的 PR 对照。[比较状态开发契约](./development.md#比较状态与缓存)

**镜头路线。** 预设按提交和对象 ID 校验，失效时显示提示并回退到自动路线。自动路线优先从包入口、导出文件开始，沿已解析重导出或调用走到核心实现，最终落到有源码位置的符号。查不到可靠关系时，路线按模块 → 文件 → 导出符号推进。相机位置使用缓动插值，缩放按对数空间插值。播放前预取沿途分片，符号渲染、点击和导览都读取同一 `symbolId` 的世界坐标。手动聚焦与导览终帧都达到符号层上切倍率，并在画布中显示目标符号。播放中滚轮或拖动即还给用户，重播从第一帧起跑。

### 计划目录

```text
codebase-atlas/
├── README.md
├── docs/mvp-plan.md
├── apps/
│   ├── cli/             # 命令、Git 输入、索引工作线程、loopback 服务
│   └── viewer/          # React 界面、Pixi 渲染、源码侧栏
├── packages/
│   ├── graph-schema/    # 快照、实体、边和源位置
│   ├── analyzer-ts/     # AST、解析、导出和可确认调用
│   ├── layout/          # 模块聚类、坐标、分片索引
│   ├── map-view/        # 语义层投影、裁剪与命中信息
│   └── tour/            # 预设校验、自动路线与镜头采样
├── demos/               # 固定提交、导览预设和发布素材说明
└── tests/fixtures/      # 解析、循环依赖、Git diff 和离线验收用例
```

## 3. 30 秒演示视频

样本选 `openai/openai-agents-js` 的提交 `8aeac0eb255dbdff9adcdc65a0eae638cbcea74f`。镜头从 `packages/agents-core` 公共入口 `src/index.ts` 沿着已核对的 `re-export` 进入 `src/run.ts`，落在 `Runner` 声明（第 627 行）。[公共入口](https://github.com/openai/openai-agents-js/blob/8aeac0eb255dbdff9adcdc65a0eae638cbcea74f/packages/agents-core/src/index.ts) · [Runner 声明](https://github.com/openai/openai-agents-js/blob/8aeac0eb255dbdff9adcdc65a0eae638cbcea74f/packages/agents-core/src/run.ts#L627)

| 时间 | 画面与操作 | 屏幕字幕 |
| --- | --- | --- |
| 0–3 秒 | 终端输入 `node apps/cli/dist/cli.js https://github.com/openai/openai-agents-js --ref 8aeac0eb255dbdff9adcdc65a0eae638cbcea74f`，浏览器切入地图页。录制前构建 CLI 并预缓存仓库源 | 15 秒读懂一个 Agent SDK 的入口 |
| 3–6 秒 | 显示真实索引进度及第一帧模块地图，停顿让 `agents-core` 和相邻模块可读 | 本地 AST 解析 · 无模型调用 |
| 6–11 秒 | 点“播放导览”，相机从全貌滑向 `agents-core`，模块随接近自动展开为文件 | 先找到核心包 |
| 11–16 秒 | `index.ts` 到 `run.ts` 的有向高亮线出现，其他边降亮度 | 顺着公开导出进入运行入口 |
| 16–21 秒 | 放大到 `Runner`，停在符号与源码声明行。已有比较基线时可在角落保留一处真实变更标记 | 放大到符号，直达源码行 |
| 21–26 秒 | 点击源码侧栏的声明行高亮，再点“回到全景” | 代码地图可以交互、可以复查 |
| 26–30 秒 | 定格一张可读的地图，显示项目名和发布后的 GitHub 地址 | 在本地打开你的仓库 |

`06–21` 秒单独剪成 X / 即刻的 15 秒版本，首帧叠仓库名，末帧叠项目名和地址。30 秒版按 1080p 录制，路线权重优先保证节点名与主高亮线在移动端预览可读。3 秒指已缓存仓库源、浏览器已连接后的首帧目标。冷下载、索引耗时分别报告，实际超过目标时用真实进度或剪辑呈现。录制时显式传入 `--ref` 固定提交，终端画面可折叠命令的长 SHA。

## 4. 里程碑与验收

以下命令是实现后的验收入口。`npm run test:*` 面向开发环境，`npx codebase-atlas-cli` 面向已经发布的 npm 包。v0.1 在本地通过打包安装验证同一个 bin。

| 阶段 | 交付 | 可执行验收 |
| --- | --- | --- |
| v0.1 A · 静态分析 | CLI 入口、解析器、版本化 JSON、可选 Git diff | `npm run test:analyzer` 以固定 fixture 断言相对路径、别名、workspace 重导出、类型边、可确认调用、未解析诊断和 1-based 行号。无 `node_modules` 的目标仓库仍能出图。`--base` 用例覆盖新增、删除和重命名 |
| v0.1 B · 地图导航 | 稳定聚类和布局、三级缩放、源码侧栏 | `npm run test:map` 连续跑两次得到相同布局，覆盖循环依赖及三层对象的可见性。浏览器验收在三个层级截图，点符号后选中的声明行与 fixture 原文相符，缩放跨阈值时焦点稳定 |
| v0.1 C · CLI 与导览 | 本地路径与 GitHub URL、浏览器自动打开、预设和自动巡航、录屏样片 | `npm run test:e2e` 验证本地输入、离线地图、公开 URL、固定提交及失败提示，并在命中图谱缓存时区分未请求基线与基线失败。验收确认 15 秒终帧选中目标且在画布符号层实际可见。导览可中断、重播，打包后可从项目外执行 npm bin，并录出 30 秒成片和 15 秒纯导览 |
| v0.2 · 开源发布打磨 | PR URL 热区、可复现实测、英文首页、许可证、贡献文档、CI 和 npm 发布 | `npm run test:release` 在 macOS / Linux 验证从 tarball 安装启动。固定 PR fixture 验证 merge base、热区统计和无法获得提交时的反馈。发布后在干净环境执行 `npx codebase-atlas-cli .`。GitHub 首页首屏包含 15 秒演示、安装命令、架构图、性能数据及仓库 Issue 入口 |

**性能准入。** 固定样本提交和 Chrome 版本，建议先用 Apple Silicon、16 GB、1920×1080 视口作为录制基准。缓存仓库源后清除图谱缓存，重复 5 次，记录页面已连接到总览可见的中位数，目标 ≤3 秒。单独记录冷启动下载与解析分段耗时。对预热后的 15 秒导览再录三次，记录规模、可见元素数量和帧间隔 P95，目标 ≤25 ms。保留每次原始结果。未达目标时先降低非焦点边和标签密度，再决定是否优化解析或分片。以上数字均为预算。

## 5. 待确认决策

| 决策 | 推荐 | 复核条件 |
| --- | --- | --- |
| TS/JS 专注 vs Tree-sitter 多语言起步 | v0.1 以 TypeScript Compiler API 覆盖 JS/TS。移动端扩展为 Swift、Objective-C、Kotlin 和 Java 增加 Tree-sitter 解析，并补充 React Native 桥接 | 有第二个确定的演示仓库、适合的语法树适配器和模块解析验收用例时，再排 Python 或 Rust |
| 力导向 vs 目录分区 + 分层布局 | 选目录分区 + ELK Layered。目录关联可解释，固定坐标适合录屏，方向更容易阅读 | 如果实际样本大多数关系集中于少数巨型循环分量，先评估模块内局部布局，再决定是否引入力导向 |
| DOM/SVG vs GPU 画布 | 选 PixiJS 画布 + React DOM 控件，Sigma.js 保留为图形需求较简单时的备选 | 先用同一图谱、同一 15 秒路线测帧间隔、标签清晰度、键盘可达性和实现复杂度，再锁定渲染依赖 |
