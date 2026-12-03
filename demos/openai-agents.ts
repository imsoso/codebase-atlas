import type { TourPreset } from '../packages/tour/src/index.ts';

export const demoRef = '8aeac0eb255dbdff9adcdc65a0eae638cbcea74f';
export const demoBase = '7589b9c40120b89a7d2d28a5a60b4defe1ed7bf5';
export const demoRepository = 'https://github.com/openai/openai-agents-js';

export const agentsTour: TourPreset = {
  repository: demoRepository,
  sha: demoRef,
  frames: [
    { time: 0, caption: 'OpenAI Agents SDK · 仓库全景' },
    { time: 5000, module: 'packages/agents-core', caption: '找到 agents-core 核心包' },
    { time: 10000, path: 'packages/agents-core/src/run.ts',
      edge: { kind: 'reexport', from: 'packages/agents-core/src/index.ts', to: 'packages/agents-core/src/run.ts' },
      caption: '顺着公开导出进入运行入口' },
    { time: 15000, path: 'packages/agents-core/src/run.ts', symbol: 'Runner', caption: 'Runner · 第 627 行' },
  ],
};
