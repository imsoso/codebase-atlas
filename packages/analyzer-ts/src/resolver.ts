import path from 'node:path';
import ts from 'typescript';
import { scriptExtension, pathOrder } from '../../graph-schema/src/index.ts';
import type { Diagnostic } from '../../graph-schema/src/index.ts';

const { posix } = path;
const virtualRoot = '/atlas';
const extensions = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];
const conditions = ['types', 'import', 'require', 'node', 'default'];

type Manifest = {
  name?: string;
  source?: string;
  module?: string;
  main?: string;
  types?: string;
  exports?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  workspaces?: string[] | { packages?: string[] };
};

export const virtualPath = (file: string) => posix.join(virtualRoot, file);
export const relativePath = (file: string) => file.startsWith(virtualRoot + '/') ? file.slice(virtualRoot.length + 1) : undefined;

function directoryContains(directory: string, file: string) {
  return directory === '.' || file.startsWith(directory + '/');
}

function exportTargets(record: unknown, subpath: string): string[] {
  if (typeof record === 'string') return record ? [record] : [];
  if (Array.isArray(record)) return record.flatMap(value => exportTargets(value, subpath));
  if (!record || typeof record !== 'object') return [];
  const fields = record as Record<string, unknown>;
  if (Object.keys(fields).some(key => key.startsWith('.'))) {
    if (Object.hasOwn(fields, subpath)) return exportTargets(fields[subpath], subpath);
    for (const key of Object.keys(fields).sort((a, b) => b.length - a.length || pathOrder(a, b))) {
      const star = key.indexOf('*');
      if (star < 0) continue;
      const prefix = key.slice(0, star);
      const suffix = key.slice(star + 1);
      if (subpath.startsWith(prefix) && subpath.endsWith(suffix) && subpath.length >= prefix.length + suffix.length) {
        const middle = subpath.slice(prefix.length, subpath.length - suffix.length);
        return exportTargets(fields[key], subpath).map(target => target.replaceAll('*', middle));
      }
    }
    return [];
  }
  return conditions.flatMap(condition => exportTargets(fields[condition], subpath));
}

function pnpmPatterns(text: string) {
  const matches = /^packages:\s*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(text)?.[1] ?? '';
  return matches.split(/\r?\n/).flatMap(line => {
    const item = /^\s*-\s+(?:"([^"]+)"|'([^']+)'|([^#]+))/.exec(line);
    return item ? [(item[1] ?? item[2] ?? item[3]).trim()] : [];
  });
}

export function makeResolver(texts: Record<string, string>, diagnostics: Diagnostic[], scope: string) {
  const files = Object.keys(texts).sort(pathOrder);
  const sources = files.filter(file => scriptExtension.test(file));
  const vfiles = new Map(files.map(file => [virtualPath(file), texts[file]]));
  const vdirs = new Set([virtualRoot]);
  for (const file of vfiles.keys()) {
    for (let dir = posix.dirname(file); !vdirs.has(dir); dir = posix.dirname(dir)) vdirs.add(dir);
  }
  const system: ts.ModuleResolutionHost = {
    fileExists: file => vfiles.has(file),
    readFile: file => vfiles.get(file),
    directoryExists: dir => vdirs.has(dir),
    getCurrentDirectory: () => virtualRoot,
    realpath: file => file,
    useCaseSensitiveFileNames: true,
  };

  const manifests = new Map<string, Manifest>();
  const patterns = new Map<string, string[]>();
  for (const file of files) {
    const dir = posix.dirname(file);
    if (posix.basename(file) === 'package.json') {
      try {
        const manifest = JSON.parse(texts[file]) as Manifest | null;
        if (!manifest || typeof manifest !== 'object') continue;
        manifests.set(dir, manifest);
        const globs = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages;
        if (globs) patterns.set(dir, [...(patterns.get(dir) ?? []), ...globs.filter(glob => typeof glob === 'string')]);
      } catch {
        diagnostics.push({ code: 'INVALID_MANIFEST', severity: 'warning', message: 'Invalid package.json: ' + file });
      }
    }
    if (posix.basename(file) === 'pnpm-workspace.yaml') {
      patterns.set(dir, [...(patterns.get(dir) ?? []), ...pnpmPatterns(texts[file])]);
    }
  }

  const packageDirs = [...manifests.keys()].filter(dir => dir !== scope && [...patterns].some(([root, globs]) => {
    if (!directoryContains(root, dir) || root === dir) return false;
    const subpath = posix.relative(root, dir);
    return globs.reduce((included, glob) => {
      const negative = glob.startsWith('!');
      const pattern = (negative ? glob.slice(1) : glob).replace(/^\.\//, '').replace(/\/$/, '');
      return posix.matchesGlob(subpath, pattern) ? !negative : included;
    }, false);
  })).sort((a, b) => b.length - a.length || pathOrder(a, b));
  const packagesByName = new Map<string, string>();
  for (const dir of [...packageDirs, scope]) {
    const name = manifests.get(dir)?.name;
    if (typeof name !== 'string') continue;
    if (!packagesByName.has(name)) packagesByName.set(name, dir);
    else diagnostics.push({ code: 'DUPLICATE_WORKSPACE_PACKAGE', severity: 'warning', message: 'Ambiguous package name: ' + name });
  }

  const defaults: ts.CompilerOptions = {
    allowJs: true, checkJs: false, noLib: true, types: [], noEmit: true,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.Preserve, allowImportingTsExtensions: true,
  };
  const configHost: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    fileExists: system.fileExists,
    readFile: system.readFile!,
    readDirectory: directory => sources.map(virtualPath).filter(file => file.startsWith(directory + '/')),
  };
  const configs = new Map<string, ts.CompilerOptions>();
  function config(file: string) {
    const cached = configs.get(file);
    if (cached) return cached;
    const path = virtualPath(file);
    const parsed = ts.parseJsonSourceFileConfigFileContent(ts.parseJsonText(path, texts[file]), configHost, posix.dirname(path), {}, path);
    for (const error of parsed.errors) {
      if (error.code === 18002 || error.code === 18003) continue;
      diagnostics.push({ code: error.code === 5083 ? 'MISSING_CONFIG' : 'INVALID_CONFIG', severity: 'warning', message: file + ': ' + ts.flattenDiagnosticMessageText(error.messageText, ' ') });
    }
    const result = { ...defaults, baseUrl: parsed.options.baseUrl, paths: parsed.options.paths, rootDirs: parsed.options.rootDirs };
    // TypeScript retains the directory that declared inherited paths on its parsed options.
    Object.assign(result, { pathsBasePath: Reflect.get(parsed.options, 'pathsBasePath') });
    configs.set(file, result);
    return result;
  }

  const optionsByFile = new Map<string, ts.CompilerOptions>();
  const namedConfigs = files.filter(file => /(?:^|\/)(?:ts|js)config[^/]*\.json$/.test(file));
  for (const file of namedConfigs) config(file);
  for (const file of sources) {
    let dir = posix.dirname(file);
    let options = defaults;
    while (directoryContains(scope, dir) || dir === scope) {
      const candidate = ['tsconfig.json', 'jsconfig.json'].map(name => posix.join(dir, name)).find(name => Object.hasOwn(texts, name));
      if (candidate) {
        options = config(candidate);
        break;
      }
      if (dir === scope || dir === '.') break;
      dir = posix.dirname(dir);
    }
    optionsByFile.set(file, options);
  }

  const reactNativeRoots = [...manifests].filter(([, manifest]) =>
    [manifest.dependencies, manifest.devDependencies, manifest.peerDependencies].some(record => record && Object.hasOwn(record, 'react-native')),
  ).map(([root]) => root);
  function isReactNative(file: string) {
    return reactNativeRoots.some(root => directoryContains(root, file));
  }

  function platformPaths(specifier: string, from: string) {
    if (!isReactNative(from) || !/^\.\.?\//.test(specifier)) return [];
    const base = posix.join(posix.dirname(from), specifier);
    if (!directoryContains(scope, base) || base.startsWith('../')) return [];
    if (Object.hasOwn(texts, base) && scriptExtension.test(base) || posix.extname(base)) return [];
    const ownPlatform = /\.(ios|android)\.[^.]+$/.exec(from)?.[1];
    const platforms = ownPlatform ? [ownPlatform] : ['ios', 'android'];
    const metroExtensions = ['.js', '.jsx', '.json', '.ts', '.tsx'];
    return [...new Set(platforms.flatMap(platform => {
      for (const stem of [base, posix.join(base, 'index')]) {
        for (const ext of metroExtensions) {
          const found = [stem + '.' + platform + ext, stem + '.native' + ext, stem + ext].find(file => Object.hasOwn(texts, file));
          if (found) return [found];
        }
      }
      return [];
    }))];
  }

  const resolutionCaches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();
  function candidate(path: string) {
    if (!directoryContains(scope, path) || path.startsWith('../') || path.startsWith('/')) return undefined;
    const exact = (name: string) => scriptExtension.test(name) && Object.hasOwn(texts, name);
    if (exact(path)) return path;
    const stem = path.replace(/\.(?:[cm]?[jt]s|[jt]sx)$/i, '');
    const mapped = /\.mjs$/i.test(path) ? ['.mts', '.d.mts'] : /\.cjs$/i.test(path) ? ['.cts', '.d.cts'] : extensions;
    return [...mapped.map(ext => stem + ext), ...extensions.map(ext => posix.join(path, 'index' + ext))].find(exact);
  }

  function workspaceEntry(dir: string, subpath = '.') {
    const manifest = manifests.get(dir);
    const exports = manifest?.exports;
    const targets = [
      ...exportTargets(exports, subpath),
      ...(subpath === '.' ? [manifest?.source, manifest?.module, manifest?.main, manifest?.types, 'src/index', 'index'] : [subpath, 'src/' + subpath.slice(2)]),
    ];
    for (const target of targets) {
      if (typeof target !== 'string' || !target || target.startsWith('/')) continue;
      const normalized = posix.join(dir, target);
      if (!directoryContains(dir, normalized)) continue;
      const found = candidate(normalized);
      if (found) return found;
      const source = target.replace(/^\.\//, '').replace(/^(?:dist|build|out|lib)(?:\/(?:esm|cjs))?\//, 'src/').replace(/\.d\.[cm]?ts$/, '.ts');
      if (source !== target) {
        const location = candidate(posix.join(dir, source));
        if (location) return location;
      }
    }
    return undefined;
  }

  const memo = new Map<string, string | undefined>();
  function resolve(specifier: string, from: string) {
    const key = from + '\0' + specifier;
    if (memo.has(key)) return memo.get(key);
    const options = optionsByFile.get(from) ?? defaults;
    let cache = resolutionCaches.get(options);
    if (!cache) {
      cache = ts.createModuleResolutionCache(virtualRoot, value => value, options);
      resolutionCaches.set(options, cache);
    }
    const resolved = ts.resolveModuleName(specifier, virtualPath(from), options, system, cache).resolvedModule;
    let found = resolved && relativePath(resolved.resolvedFileName);
    if (found && !scriptExtension.test(found)) found = undefined;
    if (!found && /^\.\.?\//.test(specifier)) found = candidate(posix.join(posix.dirname(from), specifier));
    if (!found) {
      const parts = specifier.split('/');
      const name = parts.splice(0, specifier.startsWith('@') ? 2 : 1).join('/');
      const dir = packagesByName.get(name);
      if (dir) found = workspaceEntry(dir, parts.length ? './' + parts.join('/') : '.');
    }
    memo.set(key, found);
    return found;
  }

  function unresolvedCode(specifier: string, from: string) {
    const aliases = Object.keys(optionsByFile.get(from)?.paths ?? {});
    const local = specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#') || aliases.some(alias => {
      const pieces = alias.split('*');
      return pieces.length === 1 ? alias === specifier : specifier.startsWith(pieces[0]) && specifier.endsWith(pieces[1]);
    });
    return local ? 'UNRESOLVED_IMPORT' : 'EXTERNAL_DEPENDENCY';
  }

  const modulePath = (file: string) => {
    const owned = packageDirs.find(dir => directoryContains(dir, file));
    if (owned) {
      const platformDirectory = posix.relative(owned, file).split('/')[0];
      if (isReactNative(file) && ['ios', 'android'].includes(platformDirectory)) return posix.join(owned, platformDirectory);
      return owned;
    }
    const segments = posix.relative(scope, file).split('/');
    return segments.length > 1 ? posix.join(scope, segments[0]) : scope;
  };
  const entries = new Set([scope, ...packageDirs].map(dir => workspaceEntry(dir)).filter((file): file is string => Boolean(file)));
  for (const file of sources) {
    if (/^(?:index|main)\.[^.]+$/.test(posix.basename(file)) && posix.dirname(file) === modulePath(file)) entries.add(file);
  }

  function targets(specifier: string, from: string) {
    const platform = platformPaths(specifier, from);
    return platform.length ? platform.filter(path => scriptExtension.test(path)) : [resolve(specifier, from)].filter((path): path is string => Boolean(path));
  }

  return { defaults, system, targets, isReactNative, unresolvedCode, modulePath, manifests, entries, sources };
}
