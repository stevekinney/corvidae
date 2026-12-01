import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { compile, compileModule, preprocess } from 'svelte/compiler';
import ts from 'typescript';

/** An entry of a published `exports` map: one file, or conditions that each resolve to one file. */
export type ExportTarget =
  | string
  | {
      types: string;
      browser?: string;
      svelte?: string;
      default: string;
    };

/** Where the stripped-TypeScript library lives in a packed release, beside `dist` and `src`. */
const libraryDirectory = './lib/';

/**
 * Maps one source entry of a release to its published export.
 *
 * A TypeScript module resolves for the `browser` and `svelte` conditions to the library output,
 * which a Svelte-aware bundler compiles without any consumer configuration, and for every other
 * condition to the Node server build in `dist`. A stylesheet and a data file resolve to themselves.
 * No condition other than `types` resolves to a TypeScript file.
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
  if (path.endsWith('.css')) return { types: './dist/stylesheet.d.ts', default: path };
  return path;
}

/** The library path of a source module: `./src/a/b.svelte.ts` becomes `./lib/a/b.svelte.js`. */
function libraryModulePath(sourcePath: string): string {
  return sourcePath.replace('./src/', libraryDirectory).replace(/\.ts$/, '.js');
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

/** Maps a `sideEffects` or `imports` path of a workspace manifest to the file it names in the library. */
export function librarySideEffect(pattern: string): string {
  return /^(?:\.\/)?src\/.*\.ts$/.test(pattern)
    ? pattern.replace(/^(\.\/)?src\//, '$1lib/').replace(/\.ts$/, '.js')
    : pattern;
}

/** A manifest `imports` map: each `#name` resolves to a file, or to conditions that do. */
export type ImportsMap = { [specifier: string]: string | ImportsMap };

/**
 * Points the private `#name` imports of a workspace manifest at the library, so a component that
 * imports one resolves it from the packed package. Without this map the specifier resolves to nothing.
 */
export function libraryImports(imports: ImportsMap): ImportsMap {
  return Object.fromEntries(
    Object.entries(imports).map(([key, value]) => [
      key,
      typeof value === 'string' ? librarySideEffect(value) : libraryImports(value),
    ]),
  );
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
