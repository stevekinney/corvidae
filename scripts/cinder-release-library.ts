import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { compile, compileModule, preprocess } from 'svelte/compiler';
import ts from 'typescript';
import { exportSourceTarget } from './workspace-exports.ts';

/** An entry of a published `exports` map: one file, or conditions that each resolve to one file. */
export type ExportTarget =
  | string
  | {
      types: string;
      browser?: string;
      svelte?: string;
      default: string;
    };

/**
 * The workspace directory each Cinder-family release packs. It is a table because a directory is
 * not its package's short name: `@lostgradient/cinder` lives in `components/core`.
 */
export const releaseWorkspaceDirectories = {
  cinder: 'components/core',
  editor: 'components/editor',
  chat: 'components/chat',
} as const;

/**
 * The Cinder versions a package built against `version` accepts from its application: that version
 * and every later one below the next major (owner decision, 2026-12-22). A caret would not do:
 * below 1.0 it stops at the next minor, so each Cinder minor would need a release of every package
 * that names Cinder before an application could take it.
 */
export function cinderPeerRange(version: string): string {
  return `>=${version} <${Number.parseInt(version, 10) + 1}.0.0`;
}

/**
 * The dependency fields a Cinder-family release publishes. The application supplies Cinder, so it is
 * a peer and never a dependency: a package manager that cannot match a dependency to the
 * application's version silently installs a second copy inside the package.
 */
export function releaseDependencyFields(options: {
  /** Every runtime package the release leaves external, with the version it was built against. */
  dependencies: ReadonlyMap<string, string>;
  /** Whether the release also names a package as a peer. Svelte always is one. */
  isPeer: (name: string) => boolean;
  /** The oldest Svelte version the release supports. */
  svelte: string;
}): { dependencies: Record<string, string>; peerDependencies: Record<string, string> } {
  const cinder = '@lostgradient/cinder';
  const entries = [...options.dependencies];
  return {
    dependencies: Object.fromEntries(entries.filter(([name]) => name !== cinder)),
    peerDependencies: Object.fromEntries([
      ['svelte', `^${options.svelte}`],
      ...entries
        .filter(([name]) => options.isPeer(name))
        .map(([name, version]) => [name, name === cinder ? cinderPeerRange(version) : version]),
    ]),
  };
}

/** Where the stripped-TypeScript library lives in a packed release, beside `dist` and `src`. */
const libraryDirectory = './lib/';

/**
 * Maps one source entry of a release to its published export.
 *
 * A TypeScript module resolves for the `browser` and `svelte` conditions to the library output,
 * which a Svelte-aware bundler compiles without any consumer configuration, and for every other
 * condition to the Node server build in `dist`. A stylesheet under `src` resolves to its copy in the
 * library, the file the library's own imports reach, so a consumer that imports the package root
 * and a stylesheet export loads each stylesheet once. A data file resolves to itself. No condition
 * other than `types` resolves to a TypeScript file.
 */
export function releaseExportTarget(path: string): ExportTarget {
  if (path.endsWith('.ts')) {
    if (!path.startsWith('./src/')) throw new Error(`Expected a source module: ${path}`);
    const library = libraryModulePath(path);
    return {
      types: path.replace('./src/', './.types/src/').replace(/\.ts$/, '.d.ts'),
      browser: library,
      svelte: library,
      default: path.replace('./src/', './dist/').replace(/\.ts$/, '.js'),
    };
  }
  if (path.endsWith('.css')) {
    const file = path.startsWith('./src/') ? path.replace('./src/', libraryDirectory) : path;
    return { types: './dist/stylesheet.d.ts', default: file };
  }
  return path;
}

/** The library path of a source module: `./src/a/b.svelte.ts` becomes `./lib/a/b.svelte.js`. */
function libraryModulePath(sourcePath: string): string {
  return sourcePath.replace('./src/', libraryDirectory).replace(/\.ts$/, '.js');
}

/**
 * The workspace source a published `svelte` or `browser` target was built from: `./lib/a/b.js`
 * names `./src/a/b.ts`. A target of the earlier shape, which already names `./src`, is unchanged.
 */
export function publishedSourcePath(target: string): string {
  if (!target.startsWith(libraryDirectory)) return target;
  return target.replace(libraryDirectory, './src/').replace(/\.js$/, '.ts');
}

/** An export or import target must stay inside the package and name a file there. */
export function assertPackagePath(subject: string, path: string): void {
  if (!path.startsWith('./') || path.split('/').includes('..')) {
    throw new Error(`Invalid ${subject}: ${path}`);
  }
}

/**
 * The editor's workspace entries, read from its published exports snapshot. A source-bearing entry
 * names its `svelte` target and any other its `default`; each resolves to the workspace source
 * whether the snapshot holds the earlier `./src` targets or the packed `./lib` ones. Current
 * source-bearing workspace exports add or replace entries without altering the release snapshot.
 */
export function editorEntries(
  published: Record<string, string | Record<string, string | undefined>>,
  workspaceExports: Readonly<Record<string, unknown>> = {},
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, value] of Object.entries(published)) {
    if (typeof value === 'string') continue;
    const target = value['svelte'] ?? value['default']?.replace('./dist/', './src/lib/');
    if (target === undefined) throw new Error(`Published editor export ${key} has no target`);
    result.set(key, publishedSourcePath(target));
  }
  for (const [key, value] of Object.entries(workspaceExports)) {
    const source = exportSourceTarget(value);
    if (source?.startsWith('./src/')) result.set(key, source);
  }
  result.set('.', './src/index.ts');
  return result;
}

/** Returns every file an exports map resolves to, with the condition that resolves to it. */
export function exportConditionTargets(
  target: ExportTarget,
): readonly (readonly [condition: string, path: string])[] {
  return typeof target === 'string' ? [['default', target]] : Object.entries(target);
}

/** Names each export condition other than `types` that resolves to a TypeScript file. */
export function sourceConditionViolations(exports: Iterable<[string, ExportTarget]>): string[] {
  const violations: string[] = [];
  for (const [entry, target] of exports) {
    for (const [condition, path] of exportConditionTargets(target)) {
      if (condition !== 'types' && /\.(?:[cm]?ts|tsx)$/.test(path) && !path.endsWith('.d.ts')) {
        violations.push(`${entry} (${condition}): ${path}`);
      }
    }
  }
  return violations;
}

/** Maps a `sideEffects` pattern of a workspace manifest to the file it names in the library. */
export function librarySideEffect(pattern: string): string {
  return /^(?:\.\/)?src\/.*\.ts$/.test(pattern)
    ? pattern.replace(/^(\.\/)?src\//, '$1lib/').replace(/\.ts$/, '.js')
    : pattern;
}

/** A manifest `imports` map: each `#name` resolves to a file, or to conditions that do. */
export type ImportsMap = { [specifier: string]: string | ImportsMap };

/**
 * Maps one `imports` target of a workspace manifest to the file it names in the library: a module
 * under `src` becomes its JavaScript, any other file under `src` its copy. A target outside the
 * package, and a TypeScript file outside `src`, are refused.
 */
function libraryImportTarget(key: string, path: string): string {
  assertPackagePath(`import ${key}`, path);
  if (path.endsWith('.ts')) {
    if (!path.startsWith('./src/')) {
      throw new Error(`Expected a source module for import ${key}: ${path}`);
    }
    return libraryModulePath(path);
  }
  return path.startsWith('./src/') ? path.replace('./src/', libraryDirectory) : path;
}

/**
 * Points the private `#name` imports of a workspace manifest at the library, so a component that
 * imports one resolves it from the packed package. Without this map the specifier resolves to
 * nothing. Each target gets the checks an export target gets.
 */
export function libraryImports(imports: ImportsMap, trail = ''): ImportsMap {
  return Object.fromEntries(
    Object.entries(imports).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? libraryImportTarget(`${trail}${key}`, value)
        : libraryImports(value, `${trail}${key} `),
    ]),
  );
}

/** Lists every file an `imports` map resolves to, with the specifier and conditions that reach it. */
export function importTargets(imports: ImportsMap, trail = ''): [label: string, path: string][] {
  return Object.entries(imports).flatMap(([key, value]) =>
    typeof value === 'string'
      ? [[`${trail}${key}`, value] as [string, string]]
      : importTargets(value, `${trail}${key} `),
  );
}

/** Returns each `label: path` of a target that names no file in the staged package. */
export async function missingTargets(
  stage: string,
  targets: Iterable<readonly [label: string, path: string]>,
): Promise<string[]> {
  const missing: string[] = [];
  for (const [label, path] of targets) {
    if (!(await Bun.file(join(stage, path)).exists())) missing.push(`${label}: ${path}`);
  }
  return missing;
}

function rewriteTarget(specifier: string, importer: string): string {
  if (!specifier.startsWith('.')) return specifier;
  if (specifier.endsWith('.svelte')) return specifier;
  if (/\.(?:css|json|js)$/.test(specifier)) return specifier;
  if (specifier.endsWith('.ts')) return specifier.replace(/\.ts$/, '.js');
  const candidate = resolve(dirname(importer), specifier);
  if (existsSync(candidate + '.ts')) return specifier + '.js';
  if (existsSync(join(candidate, 'index.ts'))) return specifier.replace(/\/$/, '') + '/index.js';
  return specifier;
}

/** Rewrites each relative import of a TypeScript module to name the JavaScript it becomes. */
export function rewriteModuleSpecifiers(code: string, importer: string): string {
  const file = ts.createSourceFile(importer, code, ts.ScriptTarget.Latest, true);
  const edits: { start: number; end: number; text: string }[] = [];
  const rewrite = (node: ts.Node | undefined) => {
    if (!node || !ts.isStringLiteralLike(node)) return;
    const target = rewriteTarget(node.text, importer);
    if (target !== node.text) {
      const start = node.getStart(file);
      const quote = code[start] ?? '"';
      edits.push({ start, end: node.getEnd(), text: quote + target + quote });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      rewrite(node.moduleSpecifier);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      rewrite(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return edits
    .toSorted((left, right) => right.start - left.start)
    .reduce(
      (current, { start, end, text }) => current.slice(0, start) + text + current.slice(end),
      code,
    );
}

/** Removes the types from a TypeScript module and keeps its imports, as the compiler needs them. */
export function stripTypeScript(source: string, importer: string): string {
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: importer,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      verbatimModuleSyntax: true,
      isolatedModules: true,
      sourceMap: false,
    },
  });
  const errors =
    diagnostics?.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error) ?? [];
  if (errors.length > 0) {
    throw new Error(
      `${importer}: ${errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')).join('; ')}`,
    );
  }
  return rewriteModuleSpecifiers(outputText, importer);
}

/**
 * Keeps a Svelte component as authored and points its relative imports at the JavaScript the
 * library holds. A component may use TypeScript in its markup, which only the Svelte compiler
 * can read, so its `lang="ts"` stays.
 */
async function rewriteSvelteComponent(source: string, importer: string): Promise<string> {
  const { code } = await preprocess(
    source,
    { script: ({ content }) => ({ code: rewriteModuleSpecifiers(content, importer) }) },
    { filename: importer },
  );
  return code;
}

/** Fails when an emitted component or rune module does not compile for both render targets. */
function assertCompiles(code: string, importer: string): void {
  const isComponent = importer.endsWith('.svelte');
  if (!isComponent && !importer.endsWith('.svelte.js')) return;
  for (const generate of ['client', 'server'] as const) {
    if (isComponent) compile(code, { filename: importer, generate });
    else compileModule(code, { filename: importer, generate });
  }
}

/**
 * Writes the library output for a staged `src` directory: each TypeScript module as JavaScript,
 * each Svelte component as authored, and every other file unchanged.
 */
export async function emitLibrary(sourceDirectory: string, libraryRoot: string): Promise<void> {
  for (const member of new Bun.Glob('**/*').scanSync({ cwd: sourceDirectory, dot: true })) {
    const path = join(sourceDirectory, member);
    if (statSync(path).isDirectory() || member.endsWith('.d.ts')) continue;
    const destination = join(libraryRoot, member);
    await mkdir(dirname(destination), { recursive: true });
    if (member.endsWith('.svelte')) {
      const component = await rewriteSvelteComponent(await Bun.file(path).text(), path);
      assertCompiles(component, destination);
      await Bun.write(destination, component);
    } else if (member.endsWith('.ts')) {
      const module = stripTypeScript(await Bun.file(path).text(), path);
      const emitted = destination.replace(/\.ts$/, '.js');
      assertCompiles(module, emitted);
      await Bun.write(emitted, module);
    } else {
      await Bun.write(destination, Bun.file(path));
    }
  }
}

/**
 * The staged source and declaration trees share the same relative imports. Map workspace
 * conditions to source paths in both trees and leave each private root barrel behind.
 */
export function vendoredSourceExports(
  exports: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const [key, entry] of Object.entries(exports)) {
    const source = exportSourceTarget(entry);
    if (key !== '.' && source?.startsWith('./src/')) paths[key] = source;
  }
  return paths;
}

/**
 * Where an `exports` map sends `subpath` (`.` or `./name`), or undefined when it sends it nowhere.
 * A `*` in a key stands for the same text in its target, as Node resolves a pattern.
 */
export function exportsMapTarget(
  exports: Readonly<Record<string, string>>,
  subpath: string,
): string | undefined {
  const exact = Object.hasOwn(exports, subpath) ? exports[subpath] : undefined;
  if (exact !== undefined) return exact;
  for (const [key, target] of Object.entries(exports)) {
    const star = key.indexOf('*');
    if (star === -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (subpath.length < key.length - 1 || !subpath.startsWith(prefix)) continue;
    if (!subpath.endsWith(suffix)) continue;
    return target.replace('*', subpath.slice(prefix.length, subpath.length - suffix.length));
  }
  return undefined;
}

/**
 * Rewrites each quoted `<packageName>/<subpath>` specifier in a staged file to the relative path
 * of the file the package's `exports` name, under `targetRoot` (`<stage>/src`, or `<stage>/.types/src`
 * for a declaration). A release vendors the sources of a private workspace into its own `src`, so
 * the published files cannot name the workspace. A specifier the package does not export throws:
 * leaving it would publish a file that imports a package no consumer can install.
 */
export function rewriteWorkspaceSpecifiers(options: {
  text: string;
  file: string;
  packageName: string;
  exports: Readonly<Record<string, string>>;
  targetRoot: string;
}): string {
  const { text, file, packageName, exports, targetRoot } = options;
  const escaped = packageName.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const specifier = new RegExp(`(['"])${escaped}((?:/[^'"]*)?)\\1`, 'g');
  return text.replace(specifier, (_match, quote: string, rest: string) => {
    const target = exportsMapTarget(exports, rest === '' ? '.' : `.${rest}`);
    if (target === undefined || !target.startsWith('./src/')) {
      throw new Error(
        `${file} imports ${packageName}${rest}, which ${packageName} does not export`,
      );
    }
    const relativePath = relative(dirname(file), join(targetRoot, target.slice('./src/'.length)))
      .split(sep)
      .join('/');
    return `${quote}${relativePath.startsWith('.') ? relativePath : `./${relativePath}`}${quote}`;
  });
}

/**
 * The files a vendored workspace would overwrite in the staged release: each of `vendored` that
 * `exists` already, other than the `expected` ones the release replaces on purpose. Merging two
 * source trees silently lets the second win, so a collision (two workspaces' own `src/index.ts`)
 * would publish the wrong root barrel under a green build.
 */
export function vendoredCollisions(
  vendored: Iterable<string>,
  exists: (path: string) => boolean,
  expected: readonly string[] = [],
): string[] {
  return [...vendored].filter((path) => exists(path) && !expected.includes(path)).toSorted();
}

/** Every module specifier a TypeScript module imports, re-exports or loads with `import()`. */
function typeScriptSpecifiers(code: string, importer: string): string[] {
  const file = ts.createSourceFile(importer, code, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      found.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Every module specifier a TypeScript, Svelte or CSS source names in an import position. A comment
 * or a string that only looks like an import does not count: a Svelte component is read through its
 * `<script>` blocks and a stylesheet through its `@import` rules.
 */
function importedSpecifiers(text: string, path: string): string[] {
  if (path.endsWith('.css')) {
    const withoutComments = text.replaceAll(/\/\*[\s\S]*?\*\//g, '');
    return [...withoutComments.matchAll(/@import\s+(?:url\(\s*)?(['"])([^'"\n]+)\1/g)].map(
      (match) => match[2] ?? '',
    );
  }
  if (!path.endsWith('.svelte')) return typeScriptSpecifiers(text, path);
  return [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].flatMap((match) =>
    typeScriptSpecifiers(match[1] ?? '', `${path}.ts`),
  );
}

/** The package a bare specifier names: `@scope/name` or `name`, without a subpath. */
function bareSpecifierPackage(specifier: string): string {
  const [first = '', second = ''] = specifier.split('/');
  return first.startsWith('@') ? `${first}/${second}` : first;
}

/**
 * The source files of a private workspace that the staged release files reach, and the third-party
 * packages those files import. A release that vendors the workspace copies this closure, not the
 * whole workspace, so a published package carries only the modules it uses. Each seed names a
 * workspace module as `<packageName>/<subpath>`; the closure then follows every relative import of a
 * vendored file and the workspace's own specifiers. Paths are relative to `directory`
 * (`src/utilities/clipboard.ts`). A specifier the workspace does not export, or a file that does
 * not exist, throws: a release must not publish an import that nothing resolves.
 */
export function workspaceImportClosure(options: {
  packageName: string;
  exports: Readonly<Record<string, string>>;
  directory: string;
  seeds: Iterable<string>;
}): { files: string[]; packages: string[] } {
  const { packageName, exports, directory, seeds } = options;
  const sourceRoot = join(directory, 'src');
  const files = new Set<string>();
  const packages = new Set<string>();
  const pending: string[] = [];
  const enqueueOwn = (specifier: string, importer: string): void => {
    const target = exportsMapTarget(exports, `.${specifier.slice(packageName.length)}`);
    if (target === undefined || !target.startsWith('./src/')) {
      throw new Error(`${importer} imports ${specifier}, which ${packageName} does not export`);
    }
    pending.push(target.slice('./'.length));
  };
  for (const seed of seeds) enqueueOwn(seed, 'a release file');
  while (pending.length > 0) {
    const path = pending.pop() ?? '';
    if (files.has(path)) continue;
    const file = join(directory, path);
    if (!existsSync(file)) throw new Error(`${path} is not in ${directory}`);
    files.add(path);
    if (!/\.(?:ts|svelte|css)$/.test(path)) continue;
    for (const specifier of importedSpecifiers(readFileSync(file, 'utf8'), file)) {
      if (specifier.startsWith('.')) {
        const resolved = resolve(dirname(file), specifier);
        const inside = relative(sourceRoot, resolved);
        if (inside === '..' || inside.startsWith(`..${sep}`)) {
          throw new Error(`${path} imports ${specifier}, which leaves ${packageName}'s source`);
        }
        pending.push(relative(directory, resolved).split(sep).join('/'));
      } else if (specifier === packageName || specifier.startsWith(`${packageName}/`)) {
        enqueueOwn(specifier, path);
      } else if (!specifier.startsWith('node:')) {
        packages.add(bareSpecifierPackage(specifier));
      }
    }
  }
  return { files: [...files].toSorted(), packages: [...packages].toSorted() };
}

/** Each import specifier in the file `path` that names `packageName` or one of its subpaths. */
export function workspaceSpecifiersIn(text: string, path: string, packageName: string): string[] {
  return importedSpecifiers(text, path).filter(
    (specifier) => specifier === packageName || specifier.startsWith(`${packageName}/`),
  );
}

/**
 * Where the declarations of a vendored source file live in its workspace, or undefined when it has
 * none (a stylesheet). A module declares as `.d.ts`, a component as `.svelte.d.ts`, and a data file
 * is copied beside the declarations as it is.
 */
export function vendoredDeclarationPath(sourcePath: string): string | undefined {
  if (sourcePath.endsWith('.css')) return undefined;
  if (sourcePath.endsWith('.json')) return `.types/${sourcePath}`;
  const declared = sourcePath.endsWith('.svelte')
    ? `${sourcePath}.d.ts`
    : sourcePath.replace(/\.ts$/, '.d.ts');
  return `.types/${declared}`;
}
