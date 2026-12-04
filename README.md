# Codebase Atlas

把 TypeScript、JavaScript、Swift、Objective-C、Kotlin 和 Java 仓库变成可缩放的架构地图。浏览模块、文件和符号，在源码侧栏打开真实声明或依赖语句。指定两个 Git 版本可以查看变更热区，也可以播放 15 秒导览了解入口。

## 本地运行

需要 Node.js 22.18+、npm 和 Git。

```sh
npm ci
npm run dev
```

打开命令打印的地址，即可浏览随项目附带的 workspace 示例。构建后分析其他目录、公开 GitHub 仓库或两个 Git 提交。

```sh
node apps/cli/dist/cli.js /path/to/repo
node apps/cli/dist/cli.js . --ref main --base previous
node apps/cli/dist/cli.js https://github.com/openai/openai-agents-js --ref 8aeac0eb255dbdff9adcdc65a0eae638cbcea74f
```

`--no-open` 只打印本机地址。`--json` 将完整图谱写到标准输出。运行 `--help` 查看参数。

## 移动端代码

在 React Native 仓库根目录运行 CLI，地图会索引 JS/TS、iOS 和 Android 源码。打开 JS/TS 文件后，可通过侧栏的「原生实现」跳到已匹配的原生方法。

- 相对导入会按 Metro 的默认扩展名顺序查找 iOS、Android、`.native` 和通用实现，平台文件保留各自依赖。
- `NativeModules` 和 `TurboModuleRegistry` 的字面模块名可匹配已识别的原生注册和方法。支持 JVM 的 `@ReactMethod`、Objective-C 导出宏和 Swift 的 `RCT_EXTERN_METHOD` 桥接。
- 原生分析提供语法声明、仓库内可解析导入及源码定位。构建依赖、Metro 自定义 resolver、动态桥接注册和仅在编译时生成的 Codegen 绑定需要单独解析。

## 验收

- `npm run typecheck`、`npm run test:analyzer` 和 `npm run test:map` 验证解析、Git 差异、布局与缩放。
- `npm run test:e2e` 使用本机 Chrome 验证离线流程和三层画布，保存截图到 `test-results/`。
- `npm run test:online` 验证固定提交、浅拉取比较和 GitHub 源码链接。
- `npm run test:release` 验证从打包 tarball 安装的 `codebase-atlas` 命令，并保留压缩包。
- `npm run demo` 使用 Chrome 和 FFmpeg 生成录屏和性能记录。可用 `ATLAS_CHROME` 指定 Chrome 二进制路径，用 `ATLAS_TEST_RESULTS` 指定产物目录。

[MVP 规划](./docs/mvp-plan.md) · [v0.1 开发与接口契约](./docs/development.md)
