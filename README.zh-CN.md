<div align="center">

# Codebase Atlas

**把 TypeScript、JavaScript、React Native、Swift、Objective-C、Kotlin 和 Java 仓库变成可缩放的交互式架构地图。**

[![CI](https://github.com/imsoso/codebase-atlas/actions/workflows/ci.yml/badge.svg)](https://github.com/imsoso/codebase-atlas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![npm](https://img.shields.io/badge/npm-codebase--atlas--cli-CB3837?logo=npm&logoColor=white)](https://www.npmjs.com/package/codebase-atlas-cli)

[English](./README.md) | 简体中文

<br />

<img src="./docs/assets/demo-tour.gif" alt="Codebase Atlas 15 秒自动导览演示（openai/openai-agents-js）" width="880" />

</div>

---

**Codebase Atlas** 是一款本地优先的**代码库可视化**与**静态分析工具**。只需指向本地目录、Monorepo 或公开 GitHub 仓库，即可在硬件加速的 PixiJS 画布上生成确定性的**交互式依赖图谱**与**调用关系图**——支持**三级语义缩放**（模块 → 文件 → 符号）、**全仓符号搜索**、**上下游关系导航**、**Git 变更热区**、**React Native 原生桥接追踪**以及直达源码声明行的 **15 秒导览**。

## 核心特性

- **免构建静态分析**：基于 TypeScript Compiler API 与 Tree-sitter WASM，无需在目标仓库安装 `node_modules` 或运行 Xcode/Gradle 构建即可解析。
- **三级语义缩放（模块 → 文件 → 符号）**：从宏观的 **Monorepo 模块架构**（`1×`）平滑缩放至**文件依赖图**（`1.98×`）与**符号调用图**（`4.40×`），带回滞防抖与稳定世界坐标。
- **真实源码证据，拒绝幻觉**：每条边（`import`、`import type`、`re-export`、`staticCall`、`nativeBridge`）都可直接在源码侧栏定位到精确的文件与行列范围（公开 GitHub 仓库支持固定 SHA 源码直链）。
- **全仓搜索与多跳关系导航**：按 `⌘K` 搜索全仓模块、文件（含纯重导出入口文件）及符号，并在关系面板中按方向与边类型展开上下游调用链，自动检测循环依赖。
- **React Native 跨端桥接追踪**：按 Metro 默认扩展名顺序（`.ios`、`.android`、`.native`）解析平台文件，并将 `NativeModules` / `TurboModuleRegistry` 字面调用直接匹配到 Swift（`RCT_EXTERN_METHOD`）、Objective-C 导出宏、Kotlin 与 Java（`@ReactMethod`）原生实现。
- **Git 变更热区（`--ref` 与 `--base`）**：对比任意两个提交、分支或标签（支持公开 GitHub 仓库浅拉取），在模块、文件和符号层高亮变更热区。
- **15 秒架构导览**：支持 `.codebase-atlas.json` 预设或自动生成 `0 → 5s → 10s → 15s` 导览路线，快速带新人定位核心入口与关键调用链。
- **本地优先与安全边界**：本机 HTTP 服务严格绑定 `127.0.0.1` 随机端口并校验 `Host` 与 `Origin`；支持 `--json` 导出完整快照供脚本或 CI 使用。

---

## 界面预览

<table>
  <tr>
    <td width="50%">
      <img src="./docs/assets/overview-modules.png" alt="openai/openai-agents-js 模块级架构总览" />
      <p align="center"><em><code>openai/openai-agents-js</code> 模块级总览（35 个模块，1,147 个文件）</em></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/symbol-tour.png" alt="符号级缩放与源码声明定位" />
      <p align="center"><em>15 秒导览落点：缩放至 <code>Runner</code>（第 627 行）并附带 GitHub 固定提交直链</em></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/assets/react-native-bridge.png" alt="React Native JS 到 Kotlin @ReactMethod 原生桥接追踪" width="75%" />
      <p align="center"><em>React Native 跨端桥接：从 JS/TS 调用点一键跳转至 Kotlin <code>@ReactMethod</code> 实现</em></p>
    </td>
  </tr>
</table>

---

## 快速开始

需要 **Node.js 22.18+**、**npm** 和 **Git**。

### 使用 `npx` 直接运行

```sh
# 分析本地项目或 Monorepo
npx codebase-atlas-cli /path/to/repo

# 对比两个 Git 版本查看变更热区
npx codebase-atlas-cli . --ref main --base previous

# 分析公开 GitHub 仓库的指定提交
npx codebase-atlas-cli https://github.com/openai/openai-agents-js --ref 8aeac0eb255dbdff9adcdc65a0eae638cbcea74f

# 仅打印本机地址（不自动打开浏览器），或导出完整 JSON 图谱
npx codebase-atlas-cli . --no-open
npx codebase-atlas-cli . --json > graph.json
```

### 从源码本地运行

```sh
git clone https://github.com/imsoso/codebase-atlas.git
cd codebase-atlas
npm ci
npm run dev
```

打开命令输出的 `http://127.0.0.1:<port>` 即可浏览内置示例。执行 `npm run build` 后也可直接调用打包后的 CLI：

```sh
node apps/cli/dist/cli.js /path/to/repo
```

---

## CLI 参数说明

```text
Usage: codebase-atlas <directory|github-url> [--ref <ref>] [--base <ref>] [--no-open] [--json]
```

| 参数 | 说明 |
| --- | --- |
| `<directory\|github-url>` | 本地目录（默认读取当前工作区文件）或 `https://github.com/owner/repo` 公开仓库地址 |
| `--ref <ref>` | 目标 Git 提交、分支或标签（远端仓库支持完整 40 位 SHA、`refs/heads/*` 或 `refs/tags/*`） |
| `--base <ref>` | 与 `--ref` 对比的基线 Git 版本，用于计算变更热区（需配合 `--ref` 使用） |
| `--no-open` | 仅启动本机服务并打印 `http://127.0.0.1:<port>`，不自动唤起浏览器 |
| `--json` | 将完整 `GraphSnapshot` 与 `comparison` 输出到 `stdout`（进度与诊断日志输出到 `stderr`） |

---

## 架构设计

项目采用 npm workspaces 模块化架构，将静态分析、确定性布局、语义投影与画布渲染解耦：

```mermaid
flowchart LR
    Input["本地仓库 / Git 版本 / GitHub URL"] --> CLI["apps/cli\nGit 浅拉取 · 工作线程 · 磁盘缓存"]
    CLI --> Analyzer["@atlas/analyzer-ts\nTS Compiler API · Tree-sitter WASM · RN 桥接"]
    Analyzer --> Schema["@atlas/graph-schema\n模块 · 文件 · 符号 · 边 · 变更契约"]
    Schema --> Layout["@atlas/layout\nELK 分层布局 · 强连通折叠 · 符号子网格"]
    Layout --> Server["本机 HTTP 服务 (127.0.0.1)\n分片 · 全仓搜索 · 关系导航 · 源码窗口"]
    Server --> Viewer["apps/viewer (React 19)\n搜索 · 关系面板 · 源码与证据侧栏"]
    Server --> MapView["@atlas/map-view (PixiJS v8)\n三级语义缩放 · 命中检测 · 标签避让"]
    Server --> Tour["@atlas/tour\n15 秒关键帧导览 · 对数空间缩放缓动"]
```

### 包结构

| 包名 | 路径 | 职责 |
| --- | --- | --- |
| `codebase-atlas-cli` | [`apps/cli`](./apps/cli) | CLI 入口、Git 浅拉取、Worker 线程、原子缓存与 `127.0.0.1` HTTP 服务 |
| `@atlas/viewer` | [`apps/viewer`](./apps/viewer) | React 19 前端界面、`⌘K` 全仓搜索、关系导航面板、源码定位侧栏 |
| `@atlas/analyzer-ts` | [`packages/analyzer-ts`](./packages/analyzer-ts) | TypeScript/JS Compiler API + Tree-sitter WASM（Swift/Obj-C/Kotlin/Java）+ RN 桥接 |
| `@atlas/graph-schema` | [`packages/graph-schema`](./packages/graph-schema) | 图谱快照、Git 差异、搜索与关系接口的共享类型定义 |
| `@atlas/layout` | [`packages/layout`](./packages/layout) | ELK Layered 确定性布局、SCC 循环折叠与符号子网格计算 |
| `@atlas/map-view` | [`packages/map-view`](./packages/map-view) | 三级语义缩放投影（`1×` / `1.98×` / `4.40×`）、视口裁剪与标签去重 |
| `@atlas/tour` | [`packages/tour`](./packages/tour) | 15 秒导览路线规划（预设与自动生成）及相机缓动插值 |

### 性能参考

在 Apple M3 Max（`1920×1080`）上实测 `openai/openai-agents-js`（`8aeac0eb25`，**1,147 个文件**、**35 个模块**、**19,305 条边**、**53,991 个符号**，详见 [`tests/demo.ts`](./tests/demo.ts)）：

- **总览首屏渲染中位数（清除图谱缓存后）**：`~2.38s`
- **完整冷索引与布局耗时（不含网络 Git 拉取）**：`~5.96s`

---

## 移动端与 React Native 支持

在 React Native 仓库根目录运行 CLI，即可同时索引 JS/TS、iOS（Swift / Objective-C）与 Android（Kotlin / Java）源码：

- **Metro 平台解析**：相对导入按 Metro 默认扩展名顺序（`.ios`、`.android`、`.native` 及通用实现）解析，平台文件保留各自依赖。
- **原生桥接匹配**：可追踪 `NativeModules` 与带字面模块名的 `TurboModuleRegistry` 调用，并匹配 JVM `@ReactMethod`、Objective-C 导出宏及 Swift `RCT_EXTERN_METHOD` 声明；在源码侧栏点击「原生实现」即可直接跳转。
- **分析边界**：默认免构建只读分析源码与配置文件；Metro 自定义 resolver、动态桥接注册与编译期生成的 Codegen 绑定需单独解析。

---

## 验证与测试

```sh
npm run typecheck       # 全仓 TypeScript 类型检查
npm run test:analyzer   # 静态解析、模块解析、移动端桥接与 Git 差异测试
npm run test:map        # 确定性布局、SCC 折叠与三级缩放测试
npm run test:e2e        # 本机 Chrome 端到端测试（截图输出至 test-results/）
npm run test:online     # 公开 GitHub 固定提交与浅拉取对比测试
npm run test:release    # 打包 tarball 并验证独立安装后的 CLI
npm run demo            # 使用 Chrome 与 FFmpeg 生成演示视频及性能记录
```

更多设计细节与接口契约请参阅：
- [MVP 规划与数据流](./docs/mvp-plan.md)
- [开发文档与接口契约](./docs/development.md)
- [贡献指南](./CONTRIBUTING.md)

---

## 开源协议

[MIT](./LICENSE) © 2026 Soso
