import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Comparison, Edge, FileChange, SourceRange, SourceWindow } from '../../../packages/graph-schema/src/index.ts';

export const edgeNames = { import: '导入', typeImport: '类型导入', reexport: '重导出', staticCall: '静态调用', nativeBridge: '原生桥接' };

export function CompareStatus({ comparison, head }: { comparison: Comparison; head?: string }) {
  const revisions = comparison.status !== 'not-requested' && Boolean(head);
  const base = 'baseSha' in comparison ? comparison.baseSha : undefined;
  return <div className="comparison">
    <p>{comparison.status === 'not-requested' ? '未选择比较基线'
      : comparison.status === 'unavailable' ? '变更数据不可用 · ' + ({ resolve: '版本解析', fetch: '远端获取', verify: '提交树校验', diff: '差异计算' })[comparison.failureStage]
        : comparison.changedFileCount === 0 ? '无变更' : comparison.changedFileCount + ' 个文件有变更'}</p>
    {(head || revisions) && <dl className="revisions">
      {base && <><dt>基线</dt><dd title={base}>{base.slice(0, 12)}</dd></>}
      {head && <><dt>目标</dt><dd title={head}>{head.slice(0, 12)}</dd></>}
      {comparison.status === 'unavailable' && !base && <><dt>请求基线</dt><dd title={comparison.requestedBase}>{comparison.requestedBase}</dd></>}
    </dl>}
  </div>;
}

export function Evidence({ edge, paths, onSource }: { edge: Edge; paths: Map<string, string>; onSource: (range: SourceRange) => void }) {
  return <div className="evidence">
    <div className="inspection-heading"><span className={'edge-swatch ' + edge.kind} />{edgeNames[edge.kind]}<span className="subtle">{'count' in edge ? Number(edge.count) + ' 处' : edge.locations.length + ' 处'}</span></div>
    {edge.locations.map(location => <button className="evidence-row" key={location.fileId + ':' + location.startLine + ':' + location.startColumn} onClick={() => onSource(location)}>
      <span>{paths.get(location.fileId) ?? '查看源码'}</span><b>L{location.startLine}</b>
    </button>)}
  </div>;
}

export function SourcePane({ data, end }: { data: SourceWindow; end?: number }) {
  const scroll = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroll.current && target.current) scroll.current.scrollTop = target.current.offsetTop - scroll.current.clientHeight / 2;
  }, [data]);
  return <>
    <div className="source-meta">
      <span className="source-path" title={data.path}>{data.path}</span>
      <span className="line-badge">L{data.line}{end && end > data.line ? '–' + end : ''}</span>
      {data.githubUrl && <a href={data.githubUrl} target="_blank" rel="noreferrer">在 GitHub 打开 ↗</a>}
    </div>
    <div className="code-scroll" ref={scroll} role="region" aria-label="源码窗口" tabIndex={0}>
      {data.text.split('\n').map((line, index) => {
        const number = index + data.startLine;
        const active = number >= data.line && number <= (end ?? data.line);
        return <div className={'code-line' + (active ? ' active' : '')} key={number} ref={number === data.line ? target : undefined} data-line={number}>
          <span aria-hidden="true">{number}</span><code>{line || ' '}</code>
        </div>;
      })}
    </div>
  </>;
}

export function ChangeRows({ files }: { files: FileChange[] }) {
  return <div className="change-list">{files.map(file => <div className="change-row" key={file.path} title={file.previousPath ? file.previousPath + ' → ' + file.path : file.path}>
    <code>{file.previousPath ? file.previousPath + ' → ' + file.path : file.path}</code>
    <span>{file.binary ? '二进制' : <><b className="plus">+{file.added}</b> <b className="minus">−{file.deleted}</b></>}</span>
  </div>)}</div>;
}

export function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  return <h2 className="section-title">{children}{count !== undefined && <span>{count}</span>}</h2>;
}
