# Contributing to Codebase Atlas

Thank you for your interest in contributing to **Codebase Atlas**!

## Prerequisites

- **Node.js 22.18+**
- **npm**
- **Git**

## Setup

```sh
git clone https://github.com/imsoso/codebase-atlas.git
cd codebase-atlas
npm ci
npm run dev
```

`npm run dev` builds the viewer and CLI, then launches a local server against the bundled `tests/fixtures/workspace` fixture.

## Workspace Layout

- `apps/cli` (`codebase-atlas-cli`) — CLI entrypoint, Git fetching, worker threads, disk cache, and `127.0.0.1` HTTP server
- `apps/viewer` (`@atlas/viewer`) — React 19 UI, search bar, relation panel, and source inspector
- `packages/analyzer-ts` — TypeScript/JS Compiler API + Tree-sitter WASM + React Native bridge analyzer
- `packages/graph-schema` — Shared graph, diff, search, and relation types
- `packages/layout` — Deterministic ELK Layered layout and symbol sub-grid packing
- `packages/map-view` — 3-level semantic zoom projection and hit testing
- `packages/tour` — 15-second guided tour planner and camera interpolation
- `tests/` — Analyzer, Git, layout/map, browser E2E, online, and release tarball tests

## Running Tests

Before opening a pull request, please run:

```sh
npm run typecheck
npm run build
npm run test:analyzer
npm run test:map
```

If you modify UI rendering, browser interactions, or packaging:

```sh
npm run test:e2e
npm run test:release
```

## Pull Requests

- Keep changes focused and include tests for new analyzer, layout, or viewer behaviors.
- Follow existing code style and preserve deterministic IDs/layouts across snapshots.
