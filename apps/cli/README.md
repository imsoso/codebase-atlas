# codebase-atlas-cli

Turn TypeScript, JavaScript, React Native, Swift, Objective-C, Kotlin, and Java repositories into an interactive, zoomable architecture map.

Full documentation, screenshots, and architecture diagrams: [github.com/imsoso/codebase-atlas](https://github.com/imsoso/codebase-atlas)

## Usage

Requires Node.js 22.18+ and Git.

```sh
# Analyze a local directory or monorepo
npx codebase-atlas-cli /path/to/repo

# Compare two Git refs for a diff heatmap
npx codebase-atlas-cli . --ref main --base previous

# Analyze a public GitHub repository at a pinned commit
npx codebase-atlas-cli https://github.com/openai/openai-agents-js --ref 8aeac0eb255dbdff9adcdc65a0eae638cbcea74f

# Print local viewer URL without opening a browser
npx codebase-atlas-cli . --no-open

# Emit complete GraphSnapshot JSON to stdout
npx codebase-atlas-cli . --json > graph.json
```

## Features

- **3-Level Semantic Zoom**: Modules (`1×`) → Files (`1.98×`) → Symbols (`4.40×`) on a PixiJS v8 canvas.
- **Zero-Build Static Analysis**: TypeScript Compiler API + Tree-sitter WASM (`Swift`, `Objective-C`, `Kotlin`, `Java`).
- **Full-Repo Search & Relation Navigation**: `⌘K` search across modules, files, and symbols with multi-hop caller/callee exploration.
- **React Native Bridge Tracing**: Resolves Metro platform files and links `NativeModules` / `TurboModuleRegistry` to Swift, Objective-C, Kotlin (`@ReactMethod`), and Java implementations.
- **Git Diff Heatmap**: Compare any two Git refs (including shallow-fetched GitHub commits).
- **15-Second Guided Tour**: Auto-generated or `.codebase-atlas.json` preset tour straight to source declarations.

## License

MIT
