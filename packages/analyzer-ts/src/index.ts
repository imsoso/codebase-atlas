import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import ts from 'typescript';
import { pathOrder, schemaVersion } from '../../graph-schema/src/index.ts';
import type {
  AggregateEdge, AnalysisEvent, Diagnostic, Edge, EdgeKind, FullGraph,
  Module, OverviewGraph, Repository, SourceFile, SourceRange, Symbol,
} from '../../graph-schema/src/index.ts';
import { indexNative, nativeLanguage } from './native.ts';
import { nativeMemberCall } from './react-native.ts';
import { makeResolver, relativePath, virtualPath } from './resolver.ts';

export const analyzerVersion = '3:' + ts.version;

export function stableId(kind: string, ...parts: (string | number)[]) {
  return kind + '-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

type AnalysisInput = { repository: Repository; texts: Record<string, string>; snapshotId?: string };
type AnalysisOptions = { diagnostics?: Diagnostic[]; afterOverview?: () => Promise<void> };

function range(node: ts.Node, source: ts.SourceFile, fileId: string): SourceRange {
  const start = source.getLineAndCharacterOfPosition(node.getStart(source));
  const end = source.getLineAndCharacterOfPosition(node.getEnd());
  return { fileId, startLine: start.line + 1, startColumn: start.character + 1, endLine: end.line + 1, endColumn: end.character + 1 };
}

function literalsOnly(imported: ts.ImportClause | undefined) {
  return Boolean(imported && (imported.isTypeOnly ||
    (!imported.name && imported.namedBindings && ts.isNamedImports(imported.namedBindings)
      && imported.namedBindings.elements.length > 0 && imported.namedBindings.elements.every(element => element.isTypeOnly))));
}

function dependency(node: ts.Node): [ts.StringLiteralLike, EdgeKind] | undefined {
  if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier))
    return [node.moduleSpecifier, literalsOnly(node.importClause) ? 'typeImport' : 'import'];
  if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
    const clause = node.exportClause;
    const typeOnly = node.isTypeOnly || (clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every(element => element.isTypeOnly));
    return [node.moduleSpecifier, typeOnly ? 'typeImport' : 'reexport'];
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    const expression = node.moduleReference.expression;
    if (ts.isStringLiteralLike(expression)) return [expression, node.isTypeOnly ? 'typeImport' : 'import'];
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal))
    return [node.argument.literal, 'typeImport'];
  if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteralLike(node.arguments[0])) {
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword) return [node.arguments[0], 'import'];
    if (ts.isIdentifier(node.expression) && node.expression.text === 'require') return [node.arguments[0], 'import'];
  }
  return undefined;
}

function syntaxDiagnostics(source: ts.SourceFile, fileId: string, diagnostics: Diagnostic[]) {
  const errors = (source as ts.SourceFile & { parseDiagnostics: readonly ts.DiagnosticWithLocation[] }).parseDiagnostics;
  for (const error of errors) {
    const start = source.getLineAndCharacterOfPosition(error.start);
    const end = source.getLineAndCharacterOfPosition(error.start + error.length);
    diagnostics.push({
      code: 'TS' + error.code, severity: 'warning', message: ts.flattenDiagnosticMessageText(error.messageText, ' '), fileId,
      range: { fileId, startLine: start.line + 1, startColumn: start.character + 1, endLine: end.line + 1, endColumn: end.character + 1 },
    });
  }
}

function addEdge(edges: Map<string, Edge>, kind: EdgeKind, fromId: string, toId: string, location: SourceRange) {
  const id = stableId('edge', kind, fromId, toId);
  const edge = edges.get(id);
  if (edge) edge.locations.push(location);
  else edges.set(id, { id, kind, fromId, toId, locations: [location] });
}

function aggregate(edges: Edge[], fileById: Map<string, SourceFile>, symbols: Symbol[] = []) {
  const symbolFiles = new Map(symbols.map(symbol => [symbol.id, symbol.fileId]));
  const groups = new Map<string, AggregateEdge>();
  for (const edge of edges) {
    const origin = fileById.get(symbolFiles.get(edge.fromId) ?? edge.fromId);
    const target = fileById.get(symbolFiles.get(edge.toId) ?? edge.toId);
    if (!origin || !target || origin.moduleId === target.moduleId) continue;
    const id = stableId('aggregate', edge.kind, origin.moduleId, target.moduleId);
    let group = groups.get(id);
    if (!group) {
      group = { id, kind: edge.kind, fromId: origin.moduleId, toId: target.moduleId, count: 0, locations: [] };
      groups.set(id, group);
    }
    group.count += edge.locations.length;
    group.locations.push(...edge.locations.slice(0, Math.max(0, 8 - group.locations.length)));
  }
  return [...groups.values()].sort((a, b) => pathOrder(a.id, b.id));
}

function declarationName(node: ts.Node): string | undefined {
  if (!(ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)
    || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node)
    || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
    || ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node))) return undefined;
  const name = node.name;
  if (name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name))) return name.text;
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return 'default';
}

function kindOf(node: ts.Node) {
  if (ts.isClassDeclaration(node)) return 'class';
  if (ts.isFunctionDeclaration(node)) return 'function';
  if (ts.isMethodDeclaration(node)) return 'method';
  if (ts.isInterfaceDeclaration(node)) return 'interface';
  if (ts.isTypeAliasDeclaration(node)) return 'type';
  if (ts.isEnumDeclaration(node)) return 'enum';
  if (ts.isModuleDeclaration(node)) return 'namespace';
  if (ts.isPropertyDeclaration(node) || ts.isAccessor(node)) return 'property';
  return 'variable';
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap(element => ts.isBindingElement(element) ? bindingNames(element.name) : []);
}

function hasRequireBinding(node: ts.Node): boolean {
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) return bindingNames(node.name).includes('require');
  if (ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isNamespaceImport(node) ||
    ts.isImportEqualsDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    return node.name?.text === 'require';
  }
  return false;
}

function implementation(node: ts.Declaration | undefined): ts.Declaration | undefined {
  if (!node) return undefined;
  if (ts.isConstructorDeclaration(node) && node.body) return node.parent;
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body) return node;
  if (ts.isClassDeclaration(node) && !ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.AbstractKeyword)) return node;
  return undefined;
}

function flags(node: ts.Node) {
  return ts.canHaveModifiers(node) ? ts.getCombinedModifierFlags(node as ts.Declaration) : 0;
}

function staticallyBound(node: ts.CallExpression | ts.NewExpression, declaration: ts.Declaration) {
  if (!ts.isMethodDeclaration(declaration)) return true;
  if (flags(declaration) & (ts.ModifierFlags.Static | ts.ModifierFlags.Private)) return true;
  if (declaration.name && ts.isPrivateIdentifier(declaration.name)) return true;
  if (!ts.isPropertyAccessExpression(node.expression) && !ts.isElementAccessExpression(node.expression)) return false;
  return node.expression.expression.kind === ts.SyntaxKind.SuperKeyword || ts.isNewExpression(node.expression.expression);
}

export async function* analyze(input: AnalysisInput, options: AnalysisOptions = {}): AsyncIterable<AnalysisEvent> {
  const scope = input.repository.scope;
  const diagnostics = [...(options.diagnostics ?? [])];
  const resolver = makeResolver(input.texts, diagnostics, scope);
  const snapshotId = input.snapshotId ?? stableId('snapshot', JSON.stringify(input.repository), JSON.stringify(Object.keys(input.texts).sort(pathOrder).map(file => stableId('text', file, input.texts[file]))));
  yield { type: 'progress', stage: 'parse', progress: 0.27 };

  const files = new Map<string, SourceFile>();
  const modules = new Map<string, Module>();
  const sources = new Map<string, ts.SourceFile>();
  const edges = new Map<string, Edge>();
  for (const path of [...resolver.sources, ...Object.keys(input.texts).filter(nativeLanguage)].sort(pathOrder)) {
    const modulePath = resolver.modulePath(path);
    let owner = modules.get(modulePath);
    if (!owner) {
      const name = resolver.manifests.get(modulePath)?.name;
      owner = { id: stableId('module', modulePath), path: modulePath, name: typeof name === 'string' ? name : modulePath === scope ? '根目录' : posix.basename(modulePath), fileCount: 0 };
      modules.set(modulePath, owner);
    }
    owner.fileCount++;
    const file: SourceFile = {
      id: stableId('file', path), moduleId: owner.id, path, entry: resolver.entries.has(path),
      language: nativeLanguage(path) ?? (/\.[cm]?tsx?$/i.test(path) ? 'TypeScript' : 'JavaScript'), exportedSymbolIds: [],
    };
    files.set(path, file);
    if (nativeLanguage(path)) continue;
    const source = ts.createSourceFile(virtualPath(path), input.texts[path], ts.ScriptTarget.Latest, true);
    sources.set(source.fileName, source);
    syntaxDiagnostics(source, file.id, diagnostics);
    if (scope !== '.' && !path.startsWith(scope + '/')) throw new Error('Source is outside the input scope');
  }

  for (const [path, file] of files) {
    const parsed = sources.get(virtualPath(path));
    if (!parsed) continue;
    const source = parsed;
    const shadowedScopes = new Set<ts.Node>();
    function inspectBindings(node: ts.Node) {
      if (hasRequireBinding(node)) {
        let parent: ts.Node | undefined = ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ? node.parent : node;
        const blockScoped = ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) && Boolean(node.parent.flags & ts.NodeFlags.BlockScoped);
        while (parent && !ts.isSourceFile(parent) && !ts.isFunctionLike(parent) && !(blockScoped && (ts.isBlock(parent) || ts.isForStatement(parent)))) parent = parent.parent;
        if (parent) shadowedScopes.add(parent);
      }
      ts.forEachChild(node, inspectBindings);
    }
    inspectBindings(source);

    function walk(node: ts.Node, shadowed: boolean) {
      const inShadow = shadowed || shadowedScopes.has(node);
      const dep = dependency(node);
      if (dep && !(inShadow && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
        const [target, kind] = dep;
        const found = resolver.targets(target.text, path);
        const location = range(node, source, file.id);
        if (found.length) {
          for (const destination of found) addEdge(edges, kind, file.id, files.get(destination)!.id, location);
        }
        else {
          const code = resolver.unresolvedCode(target.text, path);
          diagnostics.push({ code, message: (code === 'EXTERNAL_DEPENDENCY' ? 'External dependency: ' : 'Unresolved import: ') + target.text,
            severity: code === 'EXTERNAL_DEPENDENCY' ? 'info' : 'warning', fileId: file.id, range: location });
        }
      }
      ts.forEachChild(node, child => walk(child, inShadow));
    }
    walk(source, false);
  }

  const native = await indexNative(files.values(), input.texts, stableId, diagnostics);
  for (const edge of native.imports) addEdge(edges, 'import', edge.from, edge.to, edge.location);

  const fileById = new Map([...files.values()].map(file => [file.id, file]));
  const dependencyEdges = [...edges.values()].sort((a, b) => pathOrder(a.id, b.id));
  const aggregateEdges = aggregate(dependencyEdges, fileById);
  const evidenceIds = [...new Set(aggregateEdges.flatMap(edge => edge.locations.map(location => location.fileId)))].sort(pathOrder);
  const overview: OverviewGraph = {
    schemaVersion, snapshotId, repository: input.repository, phase: 'overview', comparison: { status: 'not-requested' },
    modules: [...modules.values()].sort((a, b) => pathOrder(a.path, b.path)),
    files: [], symbols: [], edges: [], aggregateEdges, diagnostics: [...diagnostics],
    evidenceFiles: evidenceIds.map(id => {
      const file = fileById.get(id)!;
      return { id, path: file.path, moduleId: file.moduleId };
    }),
  };
  yield { type: 'overview', graph: overview };
  await options.afterOverview?.();
  yield { type: 'progress', stage: 'symbols', progress: 0.65 };

  const host = ts.createCompilerHost(resolver.defaults, true);
  host.getCurrentDirectory = () => '/atlas';
  host.fileExists = resolver.system.fileExists;
  host.readFile = resolver.system.readFile!;
  host.directoryExists = resolver.system.directoryExists;
  host.getDirectories = () => [];
  host.realpath = file => file;
  host.getSourceFile = file => sources.get(file);
  host.resolveModuleNameLiterals = (names, containingFile) => names.map(name => {
    const source = relativePath(containingFile);
    const candidates = source ? resolver.targets(name.text, source) : [];
    const target = candidates.length === 1 ? candidates[0] : undefined;
    return {
      resolvedModule: target ? { resolvedFileName: virtualPath(target), extension: extension(target), isExternalLibraryImport: false } : undefined,
    };
  });
  const checker = ts.createProgram([...sources.keys()], resolver.defaults, host).getTypeChecker();
  const symbols: Symbol[] = [...native.symbols];
  const byNode = new Map<ts.Node, Symbol>();
  const groups = new Map<ts.Symbol, { node: ts.Declaration; view: Symbol }>();
  const ordinals = new Map<string, number>();
  for (const [path, file] of files) {
    const parsed = sources.get(virtualPath(path));
    if (!parsed) continue;
    const source = parsed;
    function visit(node: ts.Node, qualifier: string) {
      const name = declarationName(node);
      let nested = qualifier;
      if (name) {
        const declaration = node as ts.NamedDeclaration;
        const binding = declaration.name ? checker.getSymbolAtLocation(declaration.name) : undefined;
        const qualified = qualifier ? qualifier + '.' + name : name;
        const kind = kindOf(node);
        const existing = binding && groups.get(binding);
        if (existing && existing.view.kind === kind) {
          byNode.set(node, existing.view);
          if (implementation(declaration) && !implementation(existing.node)) {
            existing.node = declaration;
            existing.view.declaration = range(node, source, file.id);
          }
        } else {
          const key = JSON.stringify([path, qualified, kind]);
          const ordinal = ordinals.get(key) ?? 0;
          ordinals.set(key, ordinal + 1);
          const view: Symbol = { id: stableId('symbol', path, qualified, kind, ordinal), fileId: file.id, name, qualifiedName: qualified, kind, declaration: range(node, source, file.id) };
          symbols.push(view);
          byNode.set(node, view);
          if (binding && !existing) groups.set(binding, { node: declaration, view });
        }
        nested = qualified;
      }
      ts.forEachChild(node, child => visit(child, nested));
    }
    visit(source, '');
  }

  function viewOf(node: ts.Node | undefined) {
    if (!node) return undefined;
    const direct = byNode.get(node);
    if (direct) return direct;
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node)) && ts.isVariableDeclaration(node.parent)) return byNode.get(node.parent);
    if (ts.isConstructorDeclaration(node)) return byNode.get(node.parent);
    return undefined;
  }

  function exportView(binding: ts.Symbol) {
    const target = binding.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding;
    for (const declaration of [target.valueDeclaration, ...target.declarations ?? []]) {
      const direct = viewOf(declaration);
      if (direct) return direct;
      if (!declaration) continue;
      const assignment = ts.isExportAssignment(declaration) ? declaration.expression
        : ts.isBinaryExpression(declaration) ? declaration.right
        : declaration.parent && ts.isBinaryExpression(declaration.parent) ? declaration.parent.right : undefined;
      if (assignment && ts.isIdentifier(assignment)) {
        const source = checker.getSymbolAtLocation(assignment);
        const assigned = source && viewOf(source.valueDeclaration);
        if (assigned) return assigned;
      }
    }
    return undefined;
  }

  function bindingOf(expression: ts.Expression) {
    while (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression)) expression = expression.expression;
    const reference = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
    const binding = checker.getSymbolAtLocation(reference);
    return binding && binding.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(binding) : binding;
  }

  function resolveCall(node: ts.CallExpression | ts.NewExpression) {
    const binding = bindingOf(node.expression);
    const declared = binding?.valueDeclaration;
    if (!declared || !staticallyBound(node, declared)) return undefined;
    if (ts.isVariableDeclaration(declared)) {
      if (!(declared.parent.flags & ts.NodeFlags.Const) || !declared.initializer) return undefined;
      if (ts.isArrowFunction(declared.initializer) || ts.isFunctionExpression(declared.initializer) ||
        (ts.isNewExpression(node) && ts.isClassExpression(declared.initializer))) return viewOf(declared);
      return undefined;
    }
    if (ts.isClassDeclaration(declared)) return ts.isNewExpression(node) && implementation(declared) ? viewOf(declared) : undefined;
    const signature = checker.getResolvedSignature(node)?.declaration;
    const group = binding && groups.get(binding);
    if (signature && group && group.node !== declared && group.node !== signature && !binding?.declarations?.includes(signature)) return undefined;
    const target = group?.node ?? declared;
    return implementation(target) ? viewOf(target) : undefined;
  }

  for (const [path, file] of files) {
    const parsed = sources.get(virtualPath(path));
    if (!parsed) continue;
    const source = parsed;
    const binding = checker.getSymbolAtLocation(source);
    if (binding) file.exportedSymbolIds = [...new Set(checker.getExportsOfModule(binding).flatMap(item => exportView(item)?.id ?? []))].sort(pathOrder);
    const originPlatform = /\.(ios|android)\.[^.]+$/.exec(path)?.[1];
    function calls(node: ts.Node, caller?: Symbol) {
      const owner = ts.isFunctionLike(node) ? viewOf(node) ?? caller : caller;
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && !dependency(node)) {
        const target = resolveCall(node);
        const location = range(node, source, file.id);
        const bridge = ts.isCallExpression(node) && native.bridge.size ? nativeMemberCall(node, checker) : undefined;
        const implementations = bridge ? native.bridge.get(bridge) : undefined;
        const confirmed = implementations?.filter(item => (!originPlatform || item.platform === originPlatform)
          && implementations.filter(other => other.platform === item.platform).length === 1);
        if (confirmed?.length) {
          for (const item of confirmed) addEdge(edges, 'nativeBridge', owner?.id ?? file.id, item.symbol.id, location);
        } else if (target) addEdge(edges, 'staticCall', owner?.id ?? file.id, target.id, location);
        else diagnostics.push({ code: 'UNRESOLVED_CALL', severity: 'info', message: 'Call has no confirmed repository implementation', fileId: file.id, range: location });
      }
      ts.forEachChild(node, child => calls(child, owner));
    }
    calls(source);
  }

  symbols.sort((a, b) => pathOrder(a.id, b.id));
  const allEdges = [...edges.values()].sort((a, b) => pathOrder(a.id, b.id));
  const full: FullGraph = {
    schemaVersion, snapshotId, repository: input.repository, phase: 'full', comparison: { status: 'not-requested' },
    modules: overview.modules, files: [...files.values()], symbols, edges: allEdges, aggregateEdges: aggregate(allEdges, fileById, symbols), diagnostics,
  };
  yield { type: 'full', graph: full };
}

function extension(path: string): ts.Extension {
  const matching = Object.values(ts.Extension).sort((a, b) => b.length - a.length).find(ext => path.toLowerCase().endsWith(ext));
  return matching ?? ts.Extension.Ts;
}
