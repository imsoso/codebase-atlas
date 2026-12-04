export const schemaVersion = 1;
export const layoutVersion = 1;
export const scriptExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
export const codeExtension = /\.(?:[cm]?[jt]s|[jt]sx|swift|mm?|h|kt|kts|java)$/i;

export type Repository = {
  name: string;
  mode: 'workspace' | 'commit' | 'github';
  scope: string;
  headSha?: string;
  github?: string;
};

export type Comparison =
  | { status: 'not-requested' }
  | { status: 'unavailable'; requestedBase: string; failureStage: 'resolve' | 'fetch' | 'verify' | 'diff'; errorCode: string; baseSha?: string }
  | { status: 'ready'; requestedBase: string; baseSha: string; changedFileCount: number };

export type LineRange = { startLine: number; endLine: number };
export type SourceRange = LineRange & { fileId: string; startColumn: number; endColumn: number };
export type Diagnostic = { code: string; severity: 'info' | 'warning' | 'error'; message: string; fileId?: string; range?: SourceRange };
export type Module = { id: string; path: string; name: string; fileCount: number };
export type NativeLanguage = 'Swift' | 'Objective-C' | 'Kotlin' | 'Java';
export type SourceFile = { id: string; moduleId: string; path: string; language: 'TypeScript' | 'JavaScript' | NativeLanguage; exportedSymbolIds: string[]; entry: boolean };
export type Symbol = { id: string; fileId: string; name: string; qualifiedName: string; kind: string; declaration: SourceRange };
export type EdgeKind = 'import' | 'typeImport' | 'reexport' | 'staticCall' | 'nativeBridge';
export type Edge = { id: string; kind: EdgeKind; fromId: string; toId: string; locations: SourceRange[] };
export type AggregateEdge = Edge & { count: number };
export type EvidenceFile = Pick<SourceFile, 'id' | 'path' | 'moduleId'>;

export type FileChange = {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'type-changed';
  previousPath?: string;
  added: number;
  deleted: number;
  binary: boolean;
  currentRanges: LineRange[];
  symbolIds: string[];
};
export type Changes = { baseSha: string; headSha: string; files: Record<string, FileChange> };

type GraphCommon = {
  schemaVersion: typeof schemaVersion;
  snapshotId: string;
  repository: Repository;
  modules: Module[];
  files: SourceFile[];
  symbols: Symbol[];
  edges: Edge[];
  aggregateEdges: AggregateEdge[];
  diagnostics: Diagnostic[];
  comparison: Comparison;
};
export type OverviewGraph = GraphCommon & { phase: 'overview'; evidenceFiles: EvidenceFile[] };
export type FullGraph = GraphCommon & { phase: 'full'; changes?: Changes };
export type GraphSnapshot = OverviewGraph | FullGraph;

export type Bounds = { x: number; y: number; width: number; height: number };
export type ModuleNode = Module & { bounds: Bounds };
export type FileNode = SourceFile & { bounds: Bounds; heat?: number };
export type SymbolNode = Symbol & { bounds: Bounds; heat?: number };
export type MapLayout = {
  snapshotId: string;
  layoutVersion: typeof layoutVersion;
  bounds: Bounds;
  modules: ModuleNode[];
  files: FileNode[];
  symbolBounds: Record<string, Bounds>;
};
export type Overview = {
  snapshotId: string;
  repository: Repository;
  comparison: Comparison;
  changeSummary?: { modules: Record<string, number>; unplaced: FileChange[] };
  modules: ModuleNode[];
  edges: AggregateEdge[];
  evidenceFiles: EvidenceFile[];
  initialViewport: Bounds;
  layoutVersion: typeof layoutVersion;
};
export type ModuleDetail = {
  moduleId: string;
  files: FileNode[];
  edges: Edge[];
  entryFileIds: string[];
  symbolFileIds: string[];
  symbolFiles?: Record<string, string>;
};
export type FileDetail = {
  file: FileNode;
  edges: Edge[];
  exports: Symbol[];
  nativeImplementations?: (Symbol & { path: string })[];
  symbols: SymbolNode[];
  symbolBounds: Record<string, Bounds>;
  change?: FileChange;
};
export type SourceWindow = { path: string; startLine: number; endLine: number; line: number; text: string; githubUrl?: string };
export type SearchItem =
  | { kind: 'file'; entityId: string; fileId: string; name: string; path: string }
  | { kind: 'symbol'; entityId: string; fileId: string; name: string; path: string; qualifiedName: string; symbolKind: string; declaration: SourceRange };
export type SearchResponse = { snapshotId: string; items: SearchItem[]; nextOffset: number | null };
export type RelationDirection = 'in' | 'out' | 'both';
export type RelationKind = Extract<EdgeKind, 'staticCall' | 'nativeBridge'>;
export type RelationEndpoint =
  | { kind: 'file'; entityId: string; fileId: string; name: string; path: string }
  | { kind: 'symbol'; entityId: string; fileId: string; name: string; path: string; declaration: SourceRange };
export type RelationItem = {
  id: string;
  kind: RelationKind;
  from: RelationEndpoint;
  to: RelationEndpoint;
  locations: SourceRange[];
};
export type RelationsResponse = { snapshotId: string; items: RelationItem[]; nextOffset: number | null };
export type AnalysisEvent =
  | { type: 'progress'; stage: string; progress: number }
  | { type: 'overview'; graph: OverviewGraph }
  | { type: 'full'; graph: FullGraph };

export const pathOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function center(bounds: Bounds) {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}
