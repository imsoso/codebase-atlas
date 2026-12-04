import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { Language, Parser } from 'web-tree-sitter';
import type { Node } from 'web-tree-sitter';
import type { Diagnostic, NativeLanguage, SourceFile, SourceRange, Symbol } from '../../graph-schema/src/index.ts';

const grammars = { Swift: 'swift', 'Objective-C': 'objc', Kotlin: 'kotlin', Java: 'java' };
const require = createRequire(import.meta.url);
const languages = new Map<NativeLanguage, Promise<Language>>();
let initialization: Promise<void> | undefined;
function languageFor(language: NativeLanguage) {
  let pending = languages.get(language);
  if (!pending) {
    initialization ??= Parser.init();
    pending = initialization.then(() => Language.load(require.resolve('tree-sitter-wasms/out/tree-sitter-' + grammars[language] + '.wasm')));
    languages.set(language, pending);
  }
  return pending;
}

export function nativeLanguage(path: string): NativeLanguage | undefined {
  switch (posix.extname(path).toLowerCase()) {
    case '.swift': return 'Swift';
    case '.kt': case '.kts': return 'Kotlin';
    case '.java': return 'Java';
    case '.m': case '.mm': case '.h': return 'Objective-C';
  }
}

const kinds: Record<string, string> = {
  class_declaration: 'class', interface_declaration: 'interface', protocol_declaration: 'protocol',
  object_declaration: 'object', enum_declaration: 'enum', record_declaration: 'record',
  class_interface: 'class', class_implementation: 'class', protocol_interface: 'protocol',
  function_declaration: 'function', function_definition: 'function',
  method_declaration: 'method', method_definition: 'method', constructor_declaration: 'constructor',
  typealias_declaration: 'type', type_alias: 'type', property_declaration: 'property',
};
const containers = new Set(['class_declaration', 'interface_declaration', 'object_declaration', 'enum_declaration', 'record_declaration',
  'class_interface', 'class_implementation', 'protocol_declaration', 'protocol_interface']);

type NativeImport = { name: string; filePath: boolean; location: SourceRange };
type NativeMethod = { module: string; method: string; symbol: Symbol; platform: 'ios' | 'android' };
type NativeFile = {
  file: SourceFile;
  language: NativeLanguage;
  packageName: string;
  swiftTarget?: string;
  symbols: Symbol[];
  imports: NativeImport[];
  bridge: NativeMethod[];
  swiftBridge: NativeMethod[];
};
type Id = (kind: string, ...parts: (string | number)[]) => string;

function declarationRange(fileId: string, node: Node): SourceRange {
  return {
    fileId,
    startLine: node.startPosition.row + 1, startColumn: node.startPosition.column + 1,
    endLine: node.endPosition.row + 1, endColumn: node.endPosition.column + 1,
  };
}

function namedChildren(node: Node) {
  return node.namedChildren.filter((child): child is Node => child !== null);
}

function direct(node: Node, ...types: string[]) {
  return namedChildren(node).find(child => types.includes(child.type));
}

function declaredName(node: Node) {
  const named = node.childForFieldName('name');
  if (named) return named.childForFieldName('bound_identifier')?.text ?? named.text;
  if (node.type === 'function_definition') {
    const declarator = node.childForFieldName('declarator');
    return declarator?.childForFieldName('declarator')?.text;
  }
  return direct(node, 'type_identifier', 'simple_identifier', 'identifier')?.text;
}

function kindFor(node: Node, language: NativeLanguage) {
  if (language === 'Swift' && node.type === 'class_declaration') {
    return node.children.find(child => ['class', 'struct', 'enum', 'extension', 'actor'].includes(child?.type ?? ''))?.type ?? 'class';
  }
  return kinds[node.type];
}

function declarationImport(node: Node) {
  switch (node.type) {
    case 'import_declaration': case 'import_header': {
      const name = direct(node, 'identifier', 'scoped_identifier');
      return name && { name: name.text + (node.children.some(child => child?.type === '*' || child?.type === 'asterisk') ? '.*' : ''), filePath: false };
    }
    case 'preproc_include': {
      const path = node.childForFieldName('path');
      return path?.type === 'string_literal' && { name: path.text.slice(1, -1), filePath: true };
    }
    case 'module_import': {
      const name = node.childForFieldName('path');
      return name && { name: name.text, filePath: false };
    }
  }
}

function javaModule(node: Node) {
  if (node.type !== 'class_declaration') return undefined;
  const parent = node.childForFieldName('superclass') ?? direct(node, 'delegation_specifier', 'delegation_specifiers');
  if (!parent || !/\b(?:ReactContextBaseJavaModule|BaseJavaModule)\b/.test(parent.text)) return undefined;
  const body = node.childForFieldName('body') ?? direct(node, 'class_body');
  const method = body && namedChildren(body).find(child => ['function_declaration', 'method_declaration'].includes(child.type) && declaredName(child) === 'getName');
  const methodBody = method && (method.childForFieldName('body') ?? direct(method, 'function_body'));
  // Only accept literal registrations with no statements that could change the value.
  return methodBody ? /^(?:\{\s*return\s+|=\s*)"([A-Za-z_$][\w$]*)"\s*(?:;?\s*\})?$/.exec(methodBody.text.trim())?.[1] : undefined;
}

function maskCommentsAndStrings(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"/g, match => match.replace(/[^\r\n]/g, ' '));
}

function objcAttribute(node: Node) {
  const modifiers = direct(node, 'modifiers');
  const attribute = modifiers && namedChildren(modifiers).find(child => child.type === 'attribute' && /^@objc(?:\(|$)/.test(child.text));
  return attribute && /^@objc(?:\(\s*([\w:]+)\s*\))?$/.exec(attribute.text);
}

function externSwiftMethods(source: string) {
  const text = maskCommentsAndStrings(source);
  const registrations = [...text.matchAll(/(?:^|\n)[ \t]*@interface[ \t]+RCT_EXTERN_MODULE\s*\(\s*([A-Za-z_$][\w$]*)\s*,[^)]+\)([\s\S]*?)@end/g)];
  return registrations.flatMap(([, module, body]) =>
    [...body.matchAll(/(?:^|\n)[ \t]*RCT_EXTERN_METHOD\s*\(\s*([A-Za-z_$][\w$]*)\b/g)].map(([, method]) => module + '.' + method),
  );
}

function inspectFile(root: Node, file: SourceFile, language: NativeLanguage, id: Id, diagnostics: Diagnostic[]): NativeFile {
  const packageNode = direct(root, 'package_declaration', 'package_header');
  const packageName = (packageNode && direct(packageNode, 'scoped_identifier', 'identifier'))?.text ?? '';
  const swiftTarget = language === 'Swift' ? /(?:^|\/)Sources\/([^/]+)\//.exec(file.path)?.[1] : undefined;
  const result: NativeFile = { file, language, packageName, swiftTarget, symbols: [], imports: [], bridge: [], swiftBridge: [] };
  const ordinals = new Map<string, number>();
  function symbolFor(node: Node, name: string, qualifiedName: string, kind: string, declaration = declarationRange(file.id, node)) {
    const key = JSON.stringify([qualifiedName, kind]);
    const ordinal = ordinals.get(key) ?? 0;
    ordinals.set(key, ordinal + 1);
    const symbol = { id: id('symbol', file.path, qualifiedName, kind, ordinal), fileId: file.id, name, qualifiedName, kind, declaration };
    result.symbols.push(symbol);
    return symbol;
  }

  function objcBridge(node: Node, className: string) {
    if (node.type !== 'class_implementation') return;
    const text = maskCommentsAndStrings(node.text);
    const registration = /(?:^|\n)[ \t]*RCT_EXPORT_MODULE\s*\(\s*([\w$]*)\s*\)/.exec(text);
    if (!registration) return;
    for (const method of text.matchAll(/(?:^|\n)[ \t]*(RCT_EXPORT_METHOD)\s*\(\s*([A-Za-z_$][\w$]*)\b(?:[^(){}]|\([^(){}]*\))*\)\s*\{/g)) {
      const offset = method.index! + method[0].indexOf(method[1]);
      const previous = text.slice(0, offset);
      const extraLines = previous.split(/\r\n?|\n/);
      const startLine = node.startPosition.row + extraLines.length;
      const startColumn = (extraLines.length === 1 ? node.startPosition.column : 0) + extraLines.at(-1)!.length + 1;
      const signature = text.slice(offset, method.index! + method[0].length);
      const lines = signature.split(/\r\n?|\n/);
      const symbol = symbolFor(node, method[2], className + '.' + method[2], 'method', {
        fileId: file.id, startLine, startColumn,
        endLine: startLine + lines.length - 1, endColumn: (lines.length === 1 ? startColumn : 1) + lines.at(-1)!.length,
      });
      result.bridge.push({ module: registration[1] || className, method: method[2], symbol, platform: 'ios' });
    }
  }

  function visit(node: Node, owner = '', registered?: string) {
    const imported = declarationImport(node);
    if (imported) result.imports.push({ ...imported, location: declarationRange(file.id, node) });
    const kind = kindFor(node, language);
    const name = kind ? declaredName(node) : undefined;
    if (name && kind) {
      const qualifiedName = [owner, name].filter(Boolean).join('.');
      const symbol = symbolFor(node, name, qualifiedName, kind);
      if (registered && kind !== 'class' && /^(?:function_declaration|method_declaration)$/.test(node.type)) {
        const modifiers = direct(node, 'modifiers');
        const exported = modifiers && namedChildren(modifiers).some(child => /^@(?:com\.facebook\.react\.bridge\.)?ReactMethod\b/.test(child.text));
        const body = node.childForFieldName('body') ?? direct(node, 'function_body');
        if (exported && body) result.bridge.push({ module: registered, method: name, symbol, platform: 'android' });
        if (language === 'Swift' && body) {
          const objc = objcAttribute(node);
          if (objc) result.swiftBridge.push({ module: registered, method: objc[1]?.split(':')[0] || name, symbol, platform: 'ios' });
        }
      }
      if (language === 'Objective-C') objcBridge(node, qualifiedName);
      if (containers.has(node.type)) {
        owner = qualifiedName;
        registered = language === 'Kotlin' || language === 'Java' ? javaModule(node) : undefined;
        if (language === 'Swift' && kind === 'class') {
          const objc = objcAttribute(node);
          if (objc) registered = objc[1] || name;
        }
      } else {
        owner = qualifiedName;
        registered = undefined;
      }
    }
    if (node.isError && language !== 'Objective-C') {
      diagnostics.push({ code: 'NATIVE_PARSE_ERROR', severity: 'warning', message: 'Syntax error in ' + file.path, fileId: file.id, range: declarationRange(file.id, node) });
      return;
    }
    for (const child of namedChildren(node)) visit(child, owner, registered);
  }
  visit(root, packageName);
  return result;
}

export async function indexNative(files: Iterable<SourceFile>, texts: Record<string, string>, id: Id, diagnostics: Diagnostic[]) {
  const parsed: NativeFile[] = [];
  const parsers = new Map<NativeLanguage, Parser>();
  try {
    for (const file of files) {
      const language = nativeLanguage(file.path);
      if (!language) continue;
      let parser = parsers.get(language);
      if (!parser) {
        const grammar = await languageFor(language);
        parser = new Parser();
        parser.setLanguage(grammar);
        parsers.set(language, parser);
      }
      const tree = parser.parse(texts[file.path]);
      if (!tree) continue;
      try {
        parsed.push(inspectFile(tree.rootNode, file, language, id, diagnostics));
      } finally {
        tree.delete();
      }
    }
  } finally {
    for (const parser of parsers.values()) parser.delete();
  }

  const byPath = new Map(parsed.map(item => [item.file.path, item.file]));
  const byType = new Map<string, Set<SourceFile>>();
  const byPackage = new Map<string, Set<SourceFile>>();
  const bySwiftTarget = new Map<string, Set<SourceFile>>();
  const byBasename = new Map<string, Set<SourceFile>>();
  function add(index: Map<string, Set<SourceFile>>, key: string, file: SourceFile) {
    const existing = index.get(key);
    if (existing) existing.add(file);
    else index.set(key, new Set([file]));
  }
  for (const { file, packageName, swiftTarget, symbols, language } of parsed) {
    add(byBasename, posix.basename(file.path), file);
    if (swiftTarget) add(bySwiftTarget, swiftTarget, file);
    if (language !== 'Kotlin' && language !== 'Java') continue;
    if (packageName) add(byPackage, packageName, file);
    for (const symbol of symbols) {
      if (['class', 'interface', 'object', 'enum', 'record', 'type'].includes(symbol.kind)) add(byType, symbol.qualifiedName, file);
      if (language === 'Kotlin' && symbol.qualifiedName === [packageName, symbol.name].filter(Boolean).join('.')) add(byType, symbol.qualifiedName, file);
    }
  }

  const imports = parsed.flatMap(item => item.imports.flatMap(imported => {
    let targets: Iterable<SourceFile> = [];
    if (imported.filePath) {
      if (posix.isAbsolute(imported.name)) return [];
      const target = byPath.get(posix.join(posix.dirname(item.file.path), imported.name));
      const matches = byBasename.get(posix.basename(imported.name));
      const suffix = [...matches ?? []].filter(file => file.path === imported.name || file.path.endsWith('/' + imported.name));
      targets = target ? [target] : suffix.length === 1 ? suffix : [];
    } else if (item.language === 'Swift' || item.language === 'Objective-C') {
      targets = bySwiftTarget.get(imported.name) ?? [];
    } else if (imported.name.endsWith('.*')) {
      targets = byPackage.get(imported.name.slice(0, -2)) ?? [];
    } else {
      for (let name = imported.name; name.includes('.'); name = name.slice(0, name.lastIndexOf('.'))) {
        const matches = byType.get(name);
        if (matches) {
          if (matches.size === 1) targets = matches;
          break;
        }
      }
    }
    return [...targets].filter(file => file.id !== item.file.id).map(file => ({ from: item.file.id, to: file.id, location: imported.location }));
  }));
  const externs = new Set(parsed.filter(item => item.language === 'Objective-C').flatMap(item => externSwiftMethods(texts[item.file.path])));
  const bridge = new Map<string, NativeMethod[]>();
  const methods = parsed.flatMap(item => [...item.bridge, ...item.swiftBridge.filter(method => externs.has(method.module + '.' + method.method))]);
  for (const method of methods) {
    const key = method.module + '.' + method.method;
    const group = bridge.get(key) ?? [];
    group.push(method);
    bridge.set(key, group);
  }
  return { symbols: parsed.flatMap(item => item.symbols), imports, bridge };
}
