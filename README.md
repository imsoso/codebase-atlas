<div align="center">

# Codebase Atlas

**Turn TypeScript, JavaScript, React Native, Swift, Objective-C, Kotlin, and Java repositories into an interactive, zoomable architecture map.**

[![CI](https://github.com/imsoso/codebase-atlas/actions/workflows/ci.yml/badge.svg)](https://github.com/imsoso/codebase-atlas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![npm](https://img.shields.io/badge/npm-codebase--atlas--cli-CB3837?logo=npm&logoColor=white)](https://www.npmjs.com/package/codebase-atlas-cli)

English | [简体中文](./README.zh-CN.md)

<br />

<img src="./docs/assets/demo-tour.gif" alt="Codebase Atlas 15-second guided architecture tour on openai/openai-agents-js" width="880" />

</div>

---

**Codebase Atlas** is a local-first **codebase visualization** and **static analysis** tool. Point it at any local repository, monorepo, or public GitHub URL and it builds a deterministic **interactive dependency graph** and **call graph** rendered on a hardware-accelerated PixiJS canvas—complete with **3-level semantic zoom** (Modules → Files → Symbols), **full-repo symbol search**, **upstream/downstream relation navigation**, **Git diff heatmaps**, **React Native native-bridge tracing**, and a **15-second guided tour** straight to real source declarations.

## Why Codebase Atlas?

- **Zero-Build Static Analysis**: Uses the TypeScript Compiler API and Tree-sitter WASM—no `node_modules` installation or Xcode/Gradle build required in the target repository.
- **Semantic Zoom (Modules → Files → Symbols)**: Smoothly zoom from high-level **monorepo architecture** (`1×`) down to **file dependency graphs** (`1.98×`) and **symbol-level call graphs** (`4.40×`) with hysteresis and stable world coordinates.
- **Real Source Evidence, Never Hallucinated**: Every edge (`import`, `import type`, `re-export`, `staticCall`, `nativeBridge`) links directly to its exact file and line range in the side-by-side source inspector (with fixed-commit GitHub permalinks for remote repos).
- **Full-Repo Search & Multi-Hop Relation Panel**: Press `⌘K` to search any module, file (including pure re-export barrels), or symbol across the entire codebase, then explore multi-hop callers/callees with cycle detection.
- **React Native Cross-Platform Bridging**: Automatically resolves Metro platform extensions (`.ios`, `.android`, `.native`) and traces `NativeModules` / `TurboModuleRegistry` calls directly to Swift (`RCT_EXTERN_METHOD`), Objective-C export macros, Kotlin, and Java (`@ReactMethod`) implementations.
- **Git Diff Heatmap (`--ref` & `--base`)**: Compare any two commits, branches, or tags—even across shallow-fetched public GitHub commits—to visualize change hotspots at module, file, and symbol levels.
- **15-Second Guided Architecture Tour**: Play an auto-generated or `.codebase-atlas.json` preset camera tour (`0 → 5s → 10s → 15s`) to onboard teammates to entrypoints and key flows.
- **Local-First & Secure**: Runs a local HTTP server bound strictly to `127.0.0.1` with `Host` and `Origin` validation; supports `--json` output for scripting and CI pipelines.

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <img src="./docs/assets/overview-modules.png" alt="Module-level architecture map of openai/openai-agents-js" />
      <p align="center"><em>Module-level overview of <code>openai/openai-agents-js</code> (35 modules, 1,147 files)</em></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/symbol-tour.png" alt="Symbol-level zoom and source declaration inspector" />
      <p align="center"><em>Symbol-level zoom &amp; 15s tour landing on <code>Runner</code> (line 627) with GitHub permalink</em></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/assets/react-native-bridge.png" alt="React Native JS to Kotlin @ReactMethod native bridge tracing" width="75%" />
      <p align="center"><em>React Native cross-platform bridge: jumping from JS/TS directly to Kotlin <code>@ReactMethod</code></em></p>
    </td>
  </tr>
</table>

---

## Quick Start

Requires **Node.js 22.18+**, **npm**, and **Git**.

### Run via `npx` (or global install)

```sh
# Analyze a local project or monorepo
npx codebase-atlas-cli /path/to/repo

# Compare two Git refs for a diff heatmap
npx codebase-atlas-cli . --ref main --base previous

# Analyze a public GitHub repository at a pinned commit
npx codebase-atlas-cli https://github.com/openai/openai-agents-js --ref 8aeac0eb255dbdff9adcdc65a0eae638cbcea74f

# Print the viewer URL without opening a browser, or dump the full JSON graph
npx codebase-atlas-cli . --no-open
npx codebase-atlas-cli . --json > graph.json
```

### Run from Source (Workspace Demo)

```sh
git clone https://github.com/imsoso/codebase-atlas.git
cd codebase-atlas
npm ci
npm run dev
```

Open the printed `http://127.0.0.1:<port>` URL to explore the bundled workspace fixture. After `npm run build`, you can run the CLI directly:

```sh
node apps/cli/dist/cli.js /path/to/repo
```

---

## CLI Reference

```text
Usage: codebase-atlas <directory|github-url> [--ref <ref>] [--base <ref>] [--no-open] [--json]
```

| Option / Argument | Description |
| --- | --- |
| `<directory\|github-url>` | Local directory (analyzed as working tree by default) or `https://github.com/owner/repo` URL |
| `--ref <ref>` | Target Git commit, branch, or tag (remote URLs accept full 40-char SHA, `refs/heads/*`, or `refs/tags/*`) |
| `--base <ref>` | Baseline Git ref to compare against `--ref` for the diff heatmap (requires `--ref`) |
| `--no-open` | Start the local server and print `http://127.0.0.1:<port>` without launching a browser |
| `--json` | Emit the complete `GraphSnapshot` and `comparison` JSON to `stdout` (diagnostics go to `stderr`) |

---

## Architecture

Codebase Atlas is structured as a modular npm workspace separating static analysis, deterministic graph layout, semantic projection, and rendering:

```mermaid
flowchart LR
    Input["Local Repo / Git Ref / GitHub URL"] --> CLI["apps/cli\nGit Fetch · Worker Threads · Disk Cache"]
    CLI --> Analyzer["@atlas/analyzer-ts\nTS Compiler API · Tree-sitter WASM · RN Bridge"]
    Analyzer --> Schema["@atlas/graph-schema\nModules · Files · Symbols · Edges · Diff"]
    Schema --> Layout["@atlas/layout\nELK Layered · SCC Folding · Symbol Sub-grids"]
    Layout --> Server["Local HTTP Server (127.0.0.1)\nSnapshot Shards · Search · Relations · Source"]
    Server --> Viewer["apps/viewer (React 19)\nSearch · Relation Panel · Source Inspector"]
    Server --> MapView["@atlas/map-view (PixiJS v8)\n3-Level Semantic Zoom · Hit Testing"]
    Server --> Tour["@atlas/tour\n15s Keyframe Tour · Camera Interpolation"]
```

### Workspace Packages

| Package | Path | Responsibility |
| --- | --- | --- |
| `codebase-atlas-cli` | [`apps/cli`](./apps/cli) | CLI entrypoint, shallow Git fetching, worker threads, atomic cache, `127.0.0.1` HTTP server |
| `@atlas/viewer` | [`apps/viewer`](./apps/viewer) | React 19 UI, `⌘K` search, relation navigation panel, source code inspector |
| `@atlas/analyzer-ts` | [`packages/analyzer-ts`](./packages/analyzer-ts) | TypeScript/JS Compiler API + Tree-sitter WASM (Swift, Obj-C, Kotlin, Java) + React Native bridge |
| `@atlas/graph-schema` | [`packages/graph-schema`](./packages/graph-schema) | Shared types & versioning for snapshots, diffs, search, and relations |
| `@atlas/layout` | [`packages/layout`](./packages/layout) | Deterministic ELK Layered layout, SCC cycle folding, and symbol sub-grid packing |
| `@atlas/map-view` | [`packages/map-view`](./packages/map-view) | 3-level semantic zoom projection (`1×` / `1.98×` / `4.40×`), viewport & label culling |
| `@atlas/tour` | [`packages/tour`](./packages/tour) | 15-second guided tour planner (preset & auto-generated) and log-space camera easing |

### Benchmark Snapshot

Measured on `openai/openai-agents-js` (`8aeac0eb25`, **1,147 files**, **35 modules**, **19,305 edges**, **53,991 symbols**) on Apple M3 Max (`1920×1080`, see [`tests/demo.ts`](./tests/demo.ts)):

- **Overview time-to-first-render (median, cold graph cache)**: `~2.38s`
- **Full cold index & layout (excluding network git fetch)**: `~5.96s`

---

## React Native & Mobile Support

Run the CLI at the root of a React Native repository to index JS/TS, iOS (Swift / Objective-C), and Android (Kotlin / Java) together:

- **Metro Platform Resolution**: Relative imports resolve following Metro's extension order (`.ios`, `.android`, `.native`, generic), keeping platform-specific dependencies isolated.
- **Native Bridge Matching**: Literal `NativeModules` and `TurboModuleRegistry` calls are matched to JVM `@ReactMethod`, Objective-C export macros, and Swift `RCT_EXTERN_METHOD` declarations—click **Native Implementation** in the sidebar to jump straight to the native method.
- **Scope Note**: Default static analysis inspects source files and configs without running a build; custom Metro resolvers, dynamic bridge registration, and build-time Codegen bindings are outside zero-build scope.

---

## Development & Verification

```sh
npm run typecheck       # TypeScript type-checking across all packages
npm run test:analyzer   # Static analyzer, resolver, mobile bridge & Git diff tests
npm run test:map        # Deterministic layout, SCC folding & 3-level zoom tests
npm run test:e2e        # Local Chrome E2E tests (screenshots saved to test-results/)
npm run test:online     # Public GitHub pinned-commit & shallow-fetch tests
npm run test:release    # Pack tarball & verify standalone CLI installation
npm run demo            # Record 15s/30s demo videos & performance metrics (Chrome + FFmpeg)
```

For architecture contracts and design details, see:
- [MVP Plan & Data Flow](./docs/mvp-plan.md) (zh-CN)
- [Development & Interface Contracts](./docs/development.md) (zh-CN)
- [Contributing Guide](./CONTRIBUTING.md)

---

## License

[MIT](./LICENSE) © 2026 Soso
