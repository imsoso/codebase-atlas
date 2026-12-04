import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  Comparison, Edge, FileChange, RelationDirection, RelationEndpoint, RelationItem, RelationKind, SourceRange, SourceWindow,
} from '../../../packages/graph-schema/src/index.ts';
import { atlas, errorMessage, RequestError } from './api.ts';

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

type BranchState = {
  status: 'loading' | 'ready' | 'pending' | 'error';
  items: RelationItem[];
  nextOffset: number | null;
  loadingMore?: boolean;
  error?: string;
  expanded: boolean;
};

type RelationPanelProps = {
  snapshotId?: string;
  ready: boolean;
  entityId: string;
  entityKind: 'file' | 'symbol';
  entityName: string;
  onFocusEndpoint: (endpoint: RelationEndpoint) => void;
  onSource: (range: SourceRange) => void;
};

const directionLabels: { value: RelationDirection; label: string }[] = [
  { value: 'both', label: '全部' },
  { value: 'in', label: '上游' },
  { value: 'out', label: '下游' },
];

const kindLabels: { value: 'all' | RelationKind; label: string }[] = [
  { value: 'all', label: '全部类型' },
  { value: 'staticCall', label: '静态调用' },
  { value: 'nativeBridge', label: '原生桥接' },
];

function mergeById(existing: RelationItem[], incoming: RelationItem[]) {
  const seen = new Set(existing.map(item => item.id));
  const next = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      next.push(item);
    }
  }
  return next;
}

export function RelationPanel({
  snapshotId, ready, entityId, entityKind, entityName, onFocusEndpoint, onSource,
}: RelationPanelProps) {
  const [direction, setDirection] = useState<RelationDirection>('both');
  const [kindFilter, setKindFilter] = useState<'all' | RelationKind>('all');
  const [branches, setBranches] = useState<Record<string, BranchState>>({});
  const controllers = useRef(new Map<string, AbortController>());

  const fetchBranch = useCallback((targetId: string, branchKey: string, offset: number, appendMode: boolean) => {
    if (!snapshotId) return;
    controllers.current.get(branchKey)?.abort();
    const controller = new AbortController();
    controllers.current.set(branchKey, controller);

    setBranches(prev => {
      const current = prev[branchKey];
      return {
        ...prev,
        [branchKey]: appendMode && current
          ? { ...current, loadingMore: true, error: undefined }
          : { status: 'loading', items: [], nextOffset: null, expanded: true },
      };
    });

    const kinds: RelationKind[] = kindFilter === 'all' ? [] : [kindFilter];
    atlas.relations(snapshotId, targetId, { direction, kinds, limit: 20, offset, signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        setBranches(prev => {
          const current = prev[branchKey];
          const items = appendMode && current ? mergeById(current.items, response.items) : mergeById([], response.items);
          return {
            ...prev,
            [branchKey]: { status: 'ready', items, nextOffset: response.nextOffset, expanded: true },
          };
        });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        const pending = error instanceof RequestError && error.status === 503;
        setBranches(prev => ({
          ...prev,
          [branchKey]: {
            status: pending ? 'pending' : 'error',
            items: appendMode ? (prev[branchKey]?.items ?? []) : [],
            nextOffset: appendMode ? (prev[branchKey]?.nextOffset ?? null) : null,
            error: pending ? undefined : errorMessage(error),
            expanded: true,
          },
        }));
      });
  }, [snapshotId, direction, kindFilter]);

  useEffect(() => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    setBranches({});
    if (!snapshotId) return;
    if (!ready) {
      setBranches({ [entityId]: { status: 'pending', items: [], nextOffset: null, expanded: true } });
      return;
    }
    fetchBranch(entityId, entityId, 0, false);
  }, [snapshotId, ready, entityId, fetchBranch]);

  useEffect(() => () => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
  }, []);

  function toggleExpand(targetId: string, branchKey: string) {
    const existing = branches[branchKey];
    if (existing) {
      setBranches(prev => ({ ...prev, [branchKey]: { ...existing, expanded: !existing.expanded } }));
      return;
    }
    fetchBranch(targetId, branchKey, 0, false);
  }

  function renderBranch(nodeId: string, branchKey: string, ancestors: Set<string>, depth: number) {
    const branch = branches[branchKey];
    if (!branch || !branch.expanded) return null;
    if (branch.status === 'pending') return <p className="relation-status muted" role="status">正在索引上下游关系…</p>;
    if (branch.status === 'loading') return <p className="relation-status muted" role="status">正在加载关系…</p>;
    if (branch.status === 'error') return <p className="relation-status error" role="alert">关系读取失败：{branch.error}</p>;
    if (branch.items.length === 0) return <p className="relation-status muted">暂无匹配关系。</p>;

    return <div className="relation-list" style={{ paddingLeft: depth > 0 ? 12 : 0 }}>
      {branch.items.map(item => {
        const isIncoming = item.to.entityId === nodeId && item.from.entityId !== nodeId;
        const neighbor = isIncoming ? item.from : item.to;
        const cycle = ancestors.has(neighbor.entityId);
        const childKey = branchKey + '>' + item.id + '>' + neighbor.entityId;
        const childBranch = branches[childKey];
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(neighbor.entityId);

        return <div className="relation-item" key={item.id} data-edge-id={item.id}>
          <div className="relation-row">
            <span className={'relation-dir ' + (isIncoming ? 'in' : 'out')}>{isIncoming ? '上游' : '下游'}</span>
            <button className="relation-node" onClick={() => onFocusEndpoint(neighbor)} title={neighbor.path}>
              <span className={'edge-swatch ' + item.kind} aria-hidden="true" />
              <span className="relation-name">{neighbor.name}</span>
              <small className="relation-kind">{neighbor.kind === 'symbol' ? 'L' + neighbor.declaration.startLine : neighbor.path}</small>
            </button>
            {cycle && <span className="cycle-badge">循环</span>}
            {!cycle && depth < 4 && <button className="relation-expand" onClick={() => toggleExpand(neighbor.entityId, childKey)}
              aria-expanded={Boolean(childBranch?.expanded)}>
              {childBranch?.expanded ? '收起' : '展开'}
            </button>}
          </div>
          <div className="relation-evidence">
            <span className="relation-path" title={neighbor.path}>{neighbor.path}</span>
            <div className="relation-locs">
              {item.locations.map(loc => <button className="relation-loc" key={loc.fileId + ':' + loc.startLine + ':' + loc.startColumn}
                onClick={() => onSource(loc)} title="查看证据源码">
                L{loc.startLine}
              </button>)}
            </div>
          </div>
          {!cycle && childBranch?.expanded && renderBranch(neighbor.entityId, childKey, nextAncestors, depth + 1)}
        </div>;
      })}
      {branch.nextOffset !== null && <button className="relation-more" disabled={branch.loadingMore}
        onClick={() => fetchBranch(nodeId, branchKey, branch.nextOffset!, true)}>
        {branch.loadingMore ? '正在加载…' : '加载更多'}
      </button>}
    </div>;
  }

  const rootAncestors = new Set([entityId]);
  return <section className="relation-panel" aria-label="上下游关系">
    <SectionTitle>上下游关系</SectionTitle>
    <div className="relation-target">
      <span className="relation-badge">{entityKind === 'symbol' ? '符号' : '文件'}</span>
      <strong title={entityName}>{entityName}</strong>
      <span className="subtle">索引范围：静态调用、原生桥接</span>
    </div>
    <div className="relation-filters" role="group" aria-label="关系方向筛选">
      {directionLabels.map(option => <button key={option.value} className={'filter-chip' + (direction === option.value ? ' active' : '')}
        aria-pressed={direction === option.value} onClick={() => setDirection(option.value)}>{option.label}</button>)}
    </div>
    <div className="relation-filters" role="group" aria-label="关系类型筛选">
      {kindLabels.map(option => <button key={option.value} className={'filter-chip' + (kindFilter === option.value ? ' active' : '')}
        aria-pressed={kindFilter === option.value} onClick={() => setKindFilter(option.value)}>{option.label}</button>)}
    </div>
    {renderBranch(entityId, entityId, rootAncestors, 0)}
  </section>;
}
