# Codebase Atlas v0.1 开发文档

第一条可交付链路是用本地 TS/JS fixture 打开浏览器地图，找到包入口，点击重导出的符号，并定位到正确的声明行。先用这条链路联通 CLI、解析、布局、渲染和源码 API，再接远端仓库、Git 变更和 15 秒导览。[MVP 规划与数据流](./mvp-plan.md)

当前实现采用 Node.js 22.18+、npm workspaces、TypeScript 6.x Compiler API、Tree-sitter WASM、ELK Layered、PixiJS v8 和 React。移动端基线见本地提交 `ba5177e`。全仓符号搜索和关系视图的设计见第 7 节，验收顺序集中在 MVP 规划的待办中。[后续待办](./mvp-plan.md#6-后续待办)

## 1. 实现顺序

| 工作项 | 输入 | 完成条件 |
| --- | --- | --- |
| 1. 本地源码定位 | 一个有入口、重导出和实现的 TS fixture | 运行 CLI 后浏览器能看到模块和文件，通过符号 ID 读出正确的声明行。整个流程离线可用 |
| 2. 补齐解析与稳定布局 | workspace、JS、配置别名和循环依赖 fixtures | 无目标仓库依赖也能分析。两次独立分析生成相同实体 ID 与布局，同一快照加载明细后模块位置保持稳定 |
| 3. 接入三级缩放 | 同一个 fixture，覆盖模块、文件和符号三层 | 跨阈值时焦点稳定，层级、标签和边随视口切换。搜索和源码跳转可用键盘操作 |
| 4. 远端与变更热区 | 固定 SHA 的公开仓库、包含两次提交的本地 fixture | 公开 URL 能解析到固定提交。新增行命中符号，删除和重命名在文件级可查，用户可看出比较所用的两个 SHA |
| 5. 导览与打包 | 有效预设、失效预设和没有预设的仓库 | 预设与自动导览都能落到源码。安装本地 tarball 后能从仓库以外的目录启动，完成固定提交的录屏和性能采样 |

`analyzer-ts`、`layout`、`map-view` 和 `tour` 依赖 `graph-schema` 的共享类型。CLI 负责 Git 输入、工作线程、缓存和打包资源。Viewer 消费本地 HTTP 并实现 React、PixiJS 交互。`map-view` 中的语义投影、`tour` 中的相机采样使用可独立测试的计算函数。框架和平台依赖放在实际调用它们的包里。

## 2. CLI 与输入行为

命令形态为 `codebase-atlas <directory|github-url> [--ref <ref>] [--base <ref>] [--no-open] [--json]`。`--help` 列出支持范围。发布到 npm 后可运行 `npx codebase-atlas-cli .`。

| 用法 | 行为 |
| --- | --- |
| `codebase-atlas .` | 读取所选目录当前可见的工作区文件，普通文件夹也可用。走 Git 忽略规则时以真实仓库根解析规则，以所选目录作为扫描边界 |
| `codebase-atlas . --ref main --base previous` | 分析 `main` 的提交树，计算 `previous` 到 `main` 的直接差异。读取 Git 对象，并保持用户工作区与当前分支 |
| `codebase-atlas https://github.com/owner/repo --ref <commit> --base <commit>` | 规范化公开 GitHub 仓库 URL，独立获取目标和基线提交。`--base` 可省略。无比较时可省略 `--ref` 并使用远端默认分支 |
| `codebase-atlas . --no-open` | 启动本机服务并打印 URL，便于测试和录屏 |
| `codebase-atlas . --json` | 将完整 `GraphSnapshot` 和本次运行的 `comparison` 输出到标准输出，进度与诊断日志走标准错误。加载目标成功时，即使比较失败，也输出可用图谱并正常退出 |

目录参数解析为真实路径，支持空格及非 ASCII 字符。远端输入限 `https://github.com/owner/repo`，拉取失败时区分无效输入和获取失败。Git 命令通过参数数组执行，仓库文件只作为输入读取，跳过符号链接、子模块、依赖目录、构建产物和忽略项。工作区模式无需 Git 即可扫描普通目录。依赖与配置解析均限定在已选择的输入边界内，仓库外部模块记为未解析或外部依赖。

一个存在但没有支持文件的目录生成空快照，界面给出支持的语言与扫描范围。CLI 在参数无效时退出 `2`，输入处理或分析失败时退出 `1`，正常完成或用户正常停止浏览器模式时退出 `0`。浏览器无法自动打开时保留服务并打印 URL。收到终止信号后回收服务、工作线程和未完成的临时目录。

### 远端目标与基线

传入 `--base` 时也需指定 `--ref`。公开 GitHub 输入的两个参数都接受完整 40 位十六进制提交 SHA、`refs/heads/<branch>` 或 `refs/tags/<tag>`。省略 `--ref` 的普通分析从远端 `HEAD` 取默认版本。本地目录仍按本地 Git 解析提交、分支和标签。

在同一份 CLI 管理的对象库里分别获取目标和基线。完整 SHA 可复用已核验的本地提交及树，缺失时按 SHA 独立执行 `git fetch --depth=1`。分支、标签和默认 `HEAD` 分别浅拉取后固定为本次返回的 SHA，附注标签解引用到提交。每次抓取立即保存对应角色的结果，并核验提交及其树。直接请求完整 SHA 被拒时记录该请求失败。比较直接读取两个已取到的提交树，支持浅历史。目标获取失败终止分析。基线处理失败时保留地图，由本次运行的 `comparison` 记录阶段并显示“变更数据不可用”。[Git 浅拉取说明](https://git-scm.com/docs/git-fetch#Documentation/git-fetch.txt---depthltdepthgt)

### 比较状态与缓存

CLI 为每次运行生成 `comparison`。总览发布前确定比较结果，总览 API 和 `--json` 使用相同的字段与值。浏览器用 `status` 判断比较是否成功，成功时用 `changedFileCount` 判断扫描范围内是否有变更。

| `comparison.status` | 字段 | 总览展示 |
| --- | --- | --- |
| `not-requested` | `status` | 未选择比较基线 |
| `unavailable` | `status`、`requestedBase`、`failureStage`、`errorCode`，以及已知时的 `baseSha` | 变更数据不可用，显示失败阶段 |
| `ready` | `status`、`requestedBase`、`baseSha`、`changedFileCount`，并在完整快照提供 `changes` | `changedFileCount` 为 `0` 时显示“无变更”，大于 `0` 时显示变更文件数与地图上可定位的热区 |

`requestedBase` 保存此次输入的 `--base` 值。`failureStage` 取 `resolve`、`fetch`、`verify` 或 `diff`，分别对应版本解析、远端获取、提交树校验和差异计算。

`changedFileCount` 是扫描范围内 `changes` 的文件记录数，为非负整数，只在 `ready` 时提供。范围内的重命名计一个文件；跨扫描边界的重命名按范围内的一侧视为新增或删除。纯删除和二进制变更也按文件计数。比较成功且范围内没有记录时，完整快照仍提供 `changes`，其中的文件记录集合为空。

默认分析的图谱和布局缓存保存目标源码派生的数据。工作区图谱以选中文件和相关配置的内容指纹标识，提交图谱以仓库、扫描范围和目标 SHA 标识。图谱键还包含分析选项、schema 与解析器版本，布局键再包含布局版本与参数。精确索引扩展的缓存身份见第 7 节。成功的 `changes` 单独按仓库、扫描范围、目标 SHA、基线 SHA 与差异算法版本缓存。命中图谱缓存后仍处理本次请求的 `--base`，再把本次 `comparison`、比较诊断及可用的 `changes` 装配到响应。比较失败的状态与诊断只保留在本次运行，后续运行可以重新获取。写缓存先写临时文件，再原子发布完整产物。工作区源码读取时校验内容指纹，文件变动时提示重新索引。

## 3. 图谱与静态分析契约

`analyze(input, options)` 依次发出进度、总览和完整快照，遇到可恢复问题时附带诊断。当需要提前发布总览时，先用 AST 级导入、重导出和模块归属做聚合，再以 TypeChecker 补充完整符号和可确认的调用。为同一次分析分配一个 `snapshotId`，两个阶段共同引用该 ID。进入 `overview-ready` 前同时发布模块、聚合边及 `evidenceFiles`。该索引含聚合边 `locations` 引用的每个 `fileId`、仓库相对路径和所属 `moduleId`。服务端同时登记这些 ID 对应的源码及版本，证据从总览第一次可见时即可打开。完整图谱发布后保留已有模块和文件 ID。

| 记录 | v0.1 必需字段与约束 |
| --- | --- |
| `GraphSnapshot` | `schemaVersion` 初始为 `1`，以及 `snapshotId`、`phase`、`repository`、`modules`、`files`、`symbols`、`edges`、`diagnostics` 和必需的 `comparison`。总览阶段有 `evidenceFiles`，其条目在完整阶段可从 `files` 查到。`repository` 含显示名、输入模式与可选目标提交 SHA。工作区绝对路径保留在服务进程内 |
| `Module` | `id`、`path`、`name`、`fileCount`。按最近的 workspace 包归属。RN workspace 包的 `ios` 和 `android` 目录单独分区。普通仓库按一级目录，根目录文件单独成区 |
| `File` | `id`、`moduleId`、`path`、`language`、`exportedSymbolIds`。重导出后的公开符号 ID 指向真实声明文件 |
| `Symbol` | `id`、`fileId`、`name`、`qualifiedName`、`kind`、`declaration`。从文件路径、限定名、种类和稳定声明序号生成 ID。重载合并到可定位的实现 |
| `Edge` | `id`、`kind`、`fromId`、`toId`、`locations`。导入、类型导入和重导出连接文件。`staticCall` 指向可确认的静态实现，`nativeBridge` 指向已匹配的原生声明。两类调用以调用者符号为源，顶层调用以文件为源。聚合边按模块、方向和类型统计，保留代表性证据及总数 |
| `SourceRange` | `fileId`、`startLine`、`startColumn`、`endLine`、`endColumn`。行列从 1 开始，列按 UTF-16 代码单元计数，范围末端开区间。路径使用仓库相对 POSIX 格式 |
| `Diagnostic` | `code`、`severity`、`message`，可选 `fileId` 和源范围。常见类型包括解析错误、缺失配置、未解析别名、外部依赖及无法静态确认的调用 |
| `changes` | 在 `comparison.status` 为 `ready` 的完整快照中提供。记录 `baseSha`、`headSha`、按当前路径索引的新增与删除行数、当前侧改动行范围和重命名来源。彻底删除的文件保留路径与统计供摘要显示 |

相对路径、扩展名映射、仓库内 `tsconfig` 路径映射、workspace 包导出和 barrel 重导出优先覆盖。`import type` 和类型重导出只进类型边。混合导入按有值的语句生成普通边。字面量 `import()` 和可确认的 `require()` 归入导入边，保持来源位置信息。无法找到仓库内真实实现的调用进入诊断，避免生成猜测边。个别文件语法错误时尽量保留其余结果。

Git 比较以两个已解析提交树为输入。热度使用新增与删除行之和，当前侧变更区间与符号声明相交时才给符号标记。二进制变更只记录文件状态。纯删除通过重命名映射归入现存文件统计，或留在删除摘要。PR URL 和 merge base 对照见 [后续待办](./mvp-plan.md#6-后续待办)。

### 移动端分析

Swift（`.swift`）、Objective-C（`.m`、`.mm`、`.h`）、Kotlin（`.kt`、`.kts`）和 Java（`.java`）使用 Tree-sitter 的 WASM 语法解析。在已选择的输入范围内，连接 SwiftPM 标准 `Sources/<Target>` 导入、JVM 类型和包导入、本地 Objective-C 头文件。源码和布局沿用同一套文件与符号 ID。

识别 React Native 依赖声明后，JS/TS 相对导入按 Metro 的默认扩展名和平台顺序记录候选。共享文件可保留 iOS 和 Android 两条关系，平台文件按自身平台解析。现有桥接覆盖可追踪的 `NativeModules` 和带有字面模块名的 `TurboModuleRegistry` 调用，并匹配 JVM 的 `@ReactMethod`、Objective-C 导出宏和 Swift 的显式桥接声明。调用点与原生声明分别保留源码位置。完整快照发布后，总览补充跨模块桥接边，文件分片的 `nativeImplementations` 提供可直接聚焦的原生实现。

默认分析只读取输入范围内的源码和配置数据。Metro 自定义 resolver、构建目标和构建生成的 Codegen 绑定属于精确索引扩展范围。[Metro 解析](https://metrobundler.dev/docs/resolution/) · [RN Codegen](https://reactnative.dev/docs/the-new-architecture/using-codegen)

## 4. 本机 HTTP 服务

服务绑定 `127.0.0.1` 随机端口，CLI 使用实际绑定的端口发布 `http://127.0.0.1:<port>`。所有路由（含静态资源、状态与源码）在查索引或读文件前校验请求边界。`Host` 必须是唯一的 `127.0.0.1:<port>`。如带 `Origin`，值必须与发布的同源 URL 完全一致。校验失败返回 `403`，不返回索引或文件内容。实际端口取自监听套接字，忽略转发头，不发送跨域许可响应头。快照 ID 仅用于查找索引。此约束由打包后的 CLI 服务实现。开发预览访问源码时也经过这一边界。[Vite 关于 Host 校验与 DNS 重绑定的说明](https://vite.dev/config/server-options.html#server-allowedhosts)

源码用纯文本渲染。前端进入页面时轮询状态，终态停止轮询。静态文件从随包发布的 viewer 构建目录加载，路径依据安装位置解析。

| GET 路径 | 响应 |
| --- | --- |
| `/api/v1/status` | `state` 为 `loading`、`overview-ready`、`ready` 或 `error`。返回当前阶段与进度，以及可用时的 `snapshotId`、诊断计数和错误摘要 |
| `/api/v1/snapshots/{snapshotId}/overview` | 仓库元数据、模块边界、模块聚合边、`evidenceFiles`、初始视口、本次运行的 `comparison`（`ready` 时含 `changedFileCount`）和布局版本 |
| `/api/v1/snapshots/{snapshotId}/modules/{moduleId}` | 文件位置、模块内依赖、入口文件及可请求的符号分片 |
| `/api/v1/snapshots/{snapshotId}/files/{fileId}` | 文件元数据、进出边、导出符号、按本文件声明的 `symbolId` 索引的 `symbolBounds`、同文件与跨文件静态调用引用、可定位的原生实现、可选热区。重导出符号的坐标从声明文件分片获取。跨分片边由前端按边 ID 合并 |
| `/api/v1/snapshots/{snapshotId}/source/{fileId}?line=627` | 以目标行居中的源码窗口。总览阶段已索引的证据文件可直接读取。返回实际开始行、结束行、目标行、源码文本和可计算时的固定 GitHub 链接。单次返回最多 120 行并设置响应字节上限 |
| `/api/v1/snapshots/{snapshotId}/tour` | 校验后的预设或生成的计划，包含 15 秒关键帧以及预取对象。找不到有源码位置的起终点时返回导览不可用的原因 |

参数格式无效返回 `400`，对象未知返回 `404`，快照过期或工作区文件更新返回 `409`，分片处理中返回 `503`，分片生成失败返回 `500`。错误体固定为 `error` 对象，含 `code` 和 `message`。状态接口允许在失败状态继续读取诊断。总览已可用时若后续明细失败，界面保留现有总览并显示失败阶段。源码窗口使用 `Cache-Control: no-store`，确保打开文件时触发工作区变动校验。指定提交的源码按所选 Git 树读取。链接只有在已知 GitHub 仓库与准确提交时才生成，路径片段分别编码。

在 `overview-ready` 状态点击聚合边时，侧栏显示已发布的代表证据。点击证据直接用其 `fileId` 和起止行打开源码。已索引的文件明细若仍在生成，访问 `/files/{fileId}` 返回 `503`，已登记的证据源码仍可通过 `/source/{fileId}` 读取。未知 ID 返回 `404`。

## 5. 地图与导览

### 布局与渲染

`buildLayout` 对模块及导入、类型导入和重导出聚合边做稳定排序，折叠顶层强连通分量后交给 ELK。静态调用和原生桥接参与关系展示，其中完整快照补入的桥接边复用首帧模块坐标。循环内按排序结果安排成员位置，保留原始依赖。顶层为模块预留固定包围盒，内部文件共享同一世界坐标系。文件过密时先减少可见标签，让入口、选中项和导览目标优先出现。

布局模块在每个声明文件的包围盒内为可展示符号分配确定性的子网格。按声明起点与 `symbolId` 排序，输出 `symbolBounds[symbolId]`，包含世界坐标 `x`、`y` 及正的 `width`、`height`。每个可聚焦的符号都登记包围盒。查看器、命中检测、手动聚焦和导览使用同一份坐标。源码声明范围单独用于定位行列。相同快照下，视口大小、标签裁剪和变更标记只影响呈现，世界坐标保持稳定。

`project` 以初始适屏为 `1×`，文件层上切 `1.98×`、下切 `1.62×`，符号层上切 `4.40×`、下切 `3.60×`。达到上切阈值即进入对应层，低于下切阈值退出。阈值是起始调参值。滚轮缩放保持指针下的世界坐标，切层保留焦点 ID。模块或文件分片未就绪时，保留上一层可读内容。视口裁剪与标签去重在生成当帧对象时完成，交互命中使用同一帧的坐标和顺序。

手动聚焦符号和导览符号关键帧共用相机计算。先加载声明文件分片，用应用了源码侧栏和留白后的地图视口计算包围盒适屏倍率。目标倍率取适屏倍率与符号层上切阈值中的较大值，再受相机最大倍率限制。最大倍率始终至少等于上切阈值。过大的包围盒允许裁到边缘，目标中心保持在可用视口内。投影由此进入符号层，并优先在画布中绘制目标符号与其标签，避免被节点配额或邻近标签避让掉。

React 管理查询、选择和源码侧栏，PixiJS 管理相机、画布对象和动画帧。当前搜索按已加载实体与模块入口提供结果，选择结果后按需获取分片并聚焦。键盘可从搜索和文件列表触发相同的聚焦行为。P1 全仓查询接入后，模块在前端按 `overview.modules` 即时匹配，文件与符号通过服务端查询获取，取消搜索驱动的模块及入口分片预取，选中结果后再按需加载对应分片。画布初始化失败时，页面显示环境信息和启动故障提示。[查询契约](#查询接口)

### 15 秒导览

预设匹配仓库与 SHA，按路径加符号限定名解析成当前快照 ID。校验每个目标、引用边和关键帧时间。失效时说明原因并尝试自动生成路线。自动路线按包入口优先、可验证静态边优先、稳定 ID 打破并列的顺序选取。没有可靠依赖路径时仍可依次聚焦模块、文件与其导出符号，保持每段字幕与实际画面一致。

关键帧采用 `0 → 5000 → 10000 → 15000 ms`，分别对应总览、模块、文件链和最终符号。预取沿途分片与最终符号的声明文件分片后开始计时。导览用手动聚焦的同一相机计算生成符号终帧，完成时应用终帧的精确倍率，确保达到上切阈值且目标画在符号层。位置缓动，缩放在对数空间插值。暂停保留已播放时长，继续后重新取相对时间。拖拽与滚轮直接交还控制，重播重置为首帧。减少动态效果设置下可通过相同关键帧逐站切换。

## 6. 验证与打包

以下是代码完成后的开发入口。根目录用 `npm ci` 安装已锁定依赖，`npm run dev` 启动固定本地 fixture 的开发预览，`npm run build` 打包 viewer、内部运行时模块和 CLI。发布包来自 `apps/cli`，其中包含 bin 和 viewer 静态资源。打包验证用 `npm pack --workspace apps/cli` 生成 tarball，从临时目录安装后启动，再检查页面资源和 `--json` 输出。普通开发测试使用离线 fixture，公开仓库网络验收单独运行。

| 入口 | Fixture 或动作 | 验收断言 |
| --- | --- | --- |
| `npm run test:analyzer` | `tests/fixtures/workspace` 内设入口 `src/index.ts`，从 `src/run.ts` 重导出 `Runner`，另放一个类型导入、一个无法解析别名和一段可确认的调用 | 边类型和方向正确，导出指向实现声明，能回查边的语句范围。加入 CRLF 与非 ASCII 样例检验行列转换 |
| `npm run test:analyzer` | `tests/fixtures/changes` 的基线与目标提交，包含新增、删除和重命名 | 两个 ref 拿到预期 SHA，只给命中当前侧变更行的符号加标记。分析前后的工作区内容与当前分支一致 |
| `npm run test:analyzer`、`npm run test:e2e`、`npm run test:release` | `tests/fixtures/mobile` 的 JS/TS、Swift、Objective-C、Kotlin 和 Java 样例 | 断言平台相对导入和原生桥接边，浏览器从入口文件跳到 Swift 和 Kotlin 声明，独立安装的 tarball 能索引移动端源码 |
| `npm run test:e2e` | 同一目标 SHA 与同一图谱缓存。先省略 `--base`，随后指定一个模拟获取失败的有效基线 ref，再恢复基线获取 | 第二、三次均命中首轮的目标图谱缓存。每轮总览与 `--json` 的 `comparison` 一致，依次为 `not-requested`、`unavailable`（含 `failureStage: fetch` 和本次 `requestedBase`）、`ready`。前两轮省略 `changedFileCount` 与 `changes`。第三轮断言计数为预期正数并匹配范围内的变更记录数 |
| `npm run test:e2e` | 比较两个不同提交，文件变更全部发生在所选子目录之外 | 总览与 `--json` 均返回 `comparison.status: ready` 和 `changedFileCount: 0`。`--json` 的 `changes` 存在且文件记录为空，页面仅凭总览响应就显示“无变更” |
| `npm run test:map` | 循环依赖、聚合边和异步分片 fixture | 两次布局坐标一致，三层可见性符合阈值，回滞区域内不抖动，某个分片延迟时焦点仍有效。保存三层截图 |
| `npm run test:e2e` | 含空格的本地路径、`--no-open`、改动文件和中断导览 | 本地地图离线启动。修改文件后旧请求得到 `409`，导览可中断与重播 |
| `npm run test:e2e` | `tests/fixtures/small-tour` 使用固定小仓库和视口，先断言目标 `Runner` 的原始适屏倍率低于符号层上切阈值 | 从文件层分别手动聚焦和播放到 `15000 ms`。两次都选中同一 `symbolId`、聚焦同一世界坐标包围盒并打开同一声明行。两次都断言当前投影为符号层，并对目标区域做画布截图断言，确认其中可见 `Runner` 节点与标签 |
| `npm run test:e2e` | 本机服务同源和请求头验证 | 实际发布地址可读取页面、状态与源码。非预期 Host 或跨源 Origin 得到 `403`，响应正文不含文件内容，且不提供允许跨域读取的响应头 |
| `npm run test:e2e` | 将明细生成停在 `overview-ready` | 点击聚合边后可立即打开证据语句，已索引文件的明细返回 `503`，未知文件 ID 返回 `404`。转为 `ready` 后，现有 `fileId` 与源位置保持一致 |
| `npm run test:e2e` 的联网验收 | MVP 规划中的公开 URL 与固定 SHA | Git 获取、模块总览、真实重导出、`Runner` 第 627 行和固定链接一致。失败报告获取、解析或渲染的具体阶段 |
| `npm run test:e2e` 的联网验收 | 从空对象库浅拉取固定目标与其父提交作为基线 | 目标抓取后先断言基线对象缺失，再验证 CLI 独立获取基线。输出记录两个准确 SHA，并为 `packages/agents-core/src/metadata.ts` 生成同时含新增和删除行的统计 |
| 打包验收 | 干净临时目录安装 tarball，分析路径在安装目录之外 | npm bin 启动、页面静态资源加载、`--json` 输出可反序列化，停止后本机端口释放 |

双提交联网验收使用 `openai/openai-agents-js`，目标为 `8aeac0eb255dbdff9adcdc65a0eae638cbcea74f`，基线为 `7589b9c40120b89a7d2d28a5a60b4defe1ed7bf5`。先前只读复测确认，目标浅拉取后缺少基线对象，分别获取后 `packages/agents-core/src/metadata.ts` 的预期差异为新增 2 行、删除 2 行。[目标提交及文件差异](https://github.com/openai/openai-agents-js/commit/8aeac0eb255dbdff9adcdc65a0eae638cbcea74f) · [基线提交](https://github.com/openai/openai-agents-js/commit/7589b9c40120b89a7d2d28a5a60b4defe1ed7bf5)

性能记录同时保留仓库提交、文件与边规模、浏览器版本、设备与视口。5 次总览测量从页面连接开始，预缓存仓库源、清除图谱缓存，取中位数，目标 ≤3 秒。冷下载与索引单独计时。热身后播放三次固定导览，记录 `requestAnimationFrame` 帧间隔 P95，目标 ≤25 ms。录屏使用同一提交与配置，保留截图和原始测量数据。首帧超时的样片按真实进度呈现或剪辑。[分镜和发布验收](./mvp-plan.md#3-30-秒演示视频)

## 7. 关系导航设计草案

本节定义下一阶段的交付边界。最小闭环是全仓搜索、选中符号、查看有向邻接关系、打开调用点或声明。首轮可用当前完整快照实现，验收优先级见 MVP 待办。[后续待办](./mvp-plan.md#6-后续待办)

### 从全仓搜索到符号关系

- 在本机服务内从完整快照建立全仓文件与符号查询（覆盖无本地声明符号的纯重导出文件）和正反邻接索引。搜索结果可在文件分片加载前展示，打开结果时复用现有分片、源码和相机行为。搜索框保留前端 `overview.modules` 模块匹配，并将文件与符号检索改为调用服务端查询；模块目录浏览继续按需加载分片。
- 关系导航放在源码侧栏的关系面板。选中实体后先展示一跳，可在面板中按方向和边类型筛选、分页和继续展开。跨模块和视口外实体也可列出。点击节点驱动世界坐标画布聚焦，点击证据打开源码窗口。多跳展开由面板维护，沿路径检测循环，按边 ID 合并已加载结果。
- 上游为指向当前实体的边，下游为从当前实体出发的边。端点可为 `Symbol` 或 `SourceFile`。邻接索引严格按 `edge.fromId` 与 `edge.toId` 本身匹配：`entityId` 为 `fileId` 时只返回端点即为该文件的边（如顶层调用），不汇总文件内各声明符号的调用边（区别于文件侧栏的 `FileDetail.edges`），避免多跳展开经由同一文件串出伪路径。符号节点可跳到声明，文件节点显示路径并使用 `Edge.locations` 打开顶层调用点。面板分别提供证据和可用的声明入口。
- 首轮关系查询以已索引的 `staticCall`、`nativeBridge` 为范围。界面显示当前索引范围，并区分索引中、查询无结果和读取失败。

### 查询接口

以下为 P1 拟新增的本机 GET 路由，沿用第 4 节的请求边界与错误体。两条路由均接受整数分页参数 `limit`（默认 20，范围 1–100）和 `offset`（默认 0，非负）。超过结果末尾返回空页。`nextOffset` 为 `null` 时表示没有下一页。

| 路由 | 参数与返回 |
| --- | --- |
| `/api/v1/snapshots/{snapshotId}/search` | `q` 为去除首尾空白后长度 1–128 的关键词，在完整快照的 `files` 与 `symbols` 中按名称、限定名及相对路径匹配。返回 `snapshotId`、`items`、`nextOffset`。每项含实体类型（`file` 或 `symbol`）、实体 ID、文件 ID、显示名称和相对路径；`symbol` 项另含限定名、符号种类和声明范围。按匹配程度、实体类型优先级和稳定 ID 排序 |
| `/api/v1/snapshots/{snapshotId}/relations/{entityId}` | `entityId` 接受文件 ID 或符号 ID，只匹配 `fromId` 或 `toId` 等于 `entityId` 的直接边。`direction` 取 `in`、`out` 或 `both`，默认 `both`。可用重复的 `kind` 参数筛选支持的边类型。返回 `snapshotId`、`items`、`nextOffset`。每项包含边 ID、类型、源端、目标端和 `Edge.locations` 中的证据范围。端点包含实体类型、实体 ID、文件 ID、显示名称和相对路径，符号端点另含声明范围。按边 ID 稳定排序 |

进入 `ready` 后开放全仓查询。有效请求在 `overview-ready` 阶段返回 `503 DETAIL_PENDING`，此时搜索下拉框仍可展示本地 `overview.modules` 匹配结果，并提示文件与符号正在索引。索引失败返回 `500 DETAIL_FAILED`。无效参数返回 `400`，过期快照返回 `409`，完整快照中未知实体返回 `404`。已完成索引的查询无匹配项时返回 `200` 和空列表。

### 增补精确索引

先固定一个公开 RN 仓库提交，从可复现的 JS 入口双向核对 iOS、Android 声明和引用。记录期望边、实际边、误连、漏连和未解析原因，分开计量快速索引和精确索引的耗时。

根据基准结果逐个接入构建索引。Swift 和 Objective-C 可读取 Index Store，Kotlin 和 Java 可导入 SCIP，RN 可读取已有 Metro 解析或 Codegen 产物。由用户显式指定产物路径，并提供对应的提交、平台和构建变体。允许读取明确指定的仓外产物。其源码位置须可映射到选定快照和扫描边界，才能在 `/source/{fileId}` 打开。默认扫描继续使用已有的只读、免构建路径。[IndexStoreDB](https://github.com/swiftlang/indexstore-db) · [SCIP](https://github.com/scip-code/scip) · [Metro 解析](https://metrobundler.dev/docs/resolution/) · [RN Codegen](https://reactnative.dev/docs/the-new-architecture/using-codegen)

精确索引的图谱缓存键和 `snapshotId` 纳入产物内容指纹、导入器版本、提交、平台和构建变体。缺失、过期或变体不匹配的产物应有可读状态。新增关系元数据时，兼容字段可按可选字段处理，同时更新会影响缓存内容的分析版本。改变已有字段语义或读取兼容性时，升级 `schemaVersion` 并提供清晰的版本处理。图上保留平台、关系来源和可定位的源码依据。

### 验收第一批改动

- 在未打开过声明文件的情况下搜索 `normalize`，用键盘定位 `tests/fixtures/workspace/packages/core/src/run.ts` 的实现；搜索纯重导出文件 `core/src/index.ts` 也可直接命中文件结果。`normalize` 上游应同时包含 `boot` 符号、`Runner.run` 方法和 `packages/app/src/index.ts` 的文件级调用点（第 16 行），且从 `packages/app/src/index.ts` 文件节点继续展开时不会混入 `boot` 自身的调用边；下游应显示 `format`。
- 用 `tests/fixtures/mobile/src/index.ts` 验证第 9 行连接 Swift 和 Kotlin 的 `Device.ping`，第 10 行只连接 Java 的 `JavaDevice.ping`。两侧均可回查调用点与原生声明。第 12 行的未注册方法与第 16 行的遮蔽调用均不产生桥接边。
- 验证循环、分页、`overview-ready` 阶段保留模块搜索并提示索引暂未就绪、以及查询无结果。运行类型检查、解析、地图与浏览器回归测试。改动打包入口或依赖时再跑独立安装验收，并把新产物写入单独的 `ATLAS_TEST_RESULTS` 目录。
