/**
 * Hot-path test guard: the default Cinder suite must not walk the file tree.
 *
 * `bun run test` is the fast lane. A test that walks a directory (every component
 * stylesheet, every source file) is load-sensitive by construction: on a busy host it
 * blows bun's per-test deadline while passing on a quiet one. Cinder already has a lane
 * for such tests, `*.slow.test.ts`, which CI runs in its own `main-tests-slow` job, so
 * they still gate merges. This check keeps a new walking test from landing in the fast
 * lane.
 *
 * Scope: every `components/{core,foundation}/{src,scripts}/**\/*.test.ts` that is not a
 * `*.slow.test.ts` or `*.integration.test.ts`, plus every module those files import by a
 * relative path, followed transitively and staying inside its own workspace. A helper
 * that walks the tree makes every fast test that imports it a walking test.
 *
 * The rule is structural, not a duration budget, so the check cannot itself be
 * load-sensitive. Files are parsed with `ts.createSourceFile` and matched on syntax, so a
 * comment or string that mentions one of the names is not flagged.
 *
 * Banned: `Bun.Glob` (and `Glob` imported from `bun`), `readdirSync`, `readdir`,
 * `globSync`, a `fast-glob` or `glob` import, and `.scan(` on a Glob.
 */

import { Glob } from 'bun';
import { existsSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { cinderSourceRoots } from './lib/component-families.ts';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
// The foundation workspace's fast-lane tests (COR-2084) and each Cinder family's are held to the
// same rule.
const defaultCinderRoot = resolve(scriptDirectory, '../../../components/core');

const BANNED_IDENTIFIERS = new Set(['readdirSync', 'readdir', 'globSync']);
const BANNED_MODULES = new Set(['fast-glob', 'glob', 'node:glob']);

export type BannedUsage = { name: string; line: number };

export type HotPathViolation = BannedUsage & {
  /** Path of the offending file, relative to the Cinder package root. */
  filePath: string;
  /** Fast-lane test files that reach the offending file (itself, when it is a test). */
  reachedFrom: string[];
};

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function isBunGlob(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'Bun' &&
    node.name.text === 'Glob'
  );
}

/** `new Glob(...)` or `new Bun.Glob(...)`. */
function isGlobConstruction(node: ts.Node | undefined): boolean {
  if (node === undefined || !ts.isNewExpression(node)) return false;
  return (
    isBunGlob(node.expression) ||
    (ts.isIdentifier(node.expression) && node.expression.text === 'Glob')
  );
}

function moduleSpecifierOf(node: ts.Node): string | null {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteralLike(node.moduleSpecifier)
  ) {
    return node.moduleSpecifier.text;
  }
  if (
    ts.isCallExpression(node) &&
    node.arguments.length > 0 &&
    ts.isStringLiteralLike(node.arguments[0]!) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  ) {
    return node.arguments[0].text;
  }
  return null;
}

function parse(source: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Every banned construct in `source`, with 1-based line numbers. */
export function findBannedUsages(source: string, fileName: string): BannedUsage[] {
  const sourceFile = parse(source, fileName);
  const usages: BannedUsage[] = [];
  const seen = new Set<string>();
  const globBindings = new Set<string>();

  const record = (node: ts.Node, name: string): void => {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    const key = `${name}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    usages.push({ name, line });
  };

  walk(sourceFile, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (isGlobConstruction(node.initializer)) globBindings.add(node.name.text);
    }
  });

  walk(sourceFile, (node) => {
    if (isBunGlob(node)) record(node, 'Bun.Glob');

    if (ts.isIdentifier(node) && BANNED_IDENTIFIERS.has(node.text)) record(node, node.text);

    const specifier = moduleSpecifierOf(node);
    if (specifier !== null && BANNED_MODULES.has(specifier)) {
      record(node, specifier === 'node:glob' ? 'glob' : specifier);
    }
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier) &&
      node.moduleSpecifier.text === 'bun' &&
      node.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(node.importClause.namedBindings) &&
      node.importClause.namedBindings.elements.some(
        (element) => (element.propertyName ?? element.name).text === 'Glob',
      )
    ) {
      record(node, 'Bun.Glob');
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'scan'
    ) {
      const receiver = node.expression.expression;
      if (
        isGlobConstruction(receiver) ||
        (ts.isIdentifier(receiver) && globBindings.has(receiver.text))
      ) {
        record(node, '.scan(');
      }
    }
  });

  return usages.toSorted((a, b) => a.line - b.line);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** Resolve a relative import specifier to a TypeScript file inside `root`, or null. */
function resolveRelativeImport(from: string, specifier: string, root: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(from), specifier);
  const stem = base.replace(/\.(?:js|mjs)$/, '');
  const candidates = [base, `${base}.ts`, `${stem}.ts`, `${base}.tsx`, resolve(base, 'index.ts')];
  const found = candidates.find(isFile);
  if (found === undefined) return null;
  if (!found.endsWith('.ts') && !found.endsWith('.tsx')) return null;
  if (found !== root && !found.startsWith(root + sep)) return null;
  return found;
}

function isFastLaneTest(path: string): boolean {
  return !path.endsWith('.slow.test.ts') && !path.endsWith('.integration.test.ts');
}

/** Scan the fast-lane tests under `cinderRoot` and everything they import. */
export async function findHotPathViolations(
  cinderRoot: string = defaultCinderRoot,
): Promise<HotPathViolation[]> {
  const root = resolve(cinderRoot);
  const reachedFrom = new Map<string, Set<string>>();
  const sources = new Map<string, string>();

  const testFiles: string[] = [];
  for (const directory of ['src', 'scripts']) {
    const directoryPath = resolve(root, directory);
    if (!existsSync(directoryPath)) continue;
    for await (const relativePath of new Glob('**/*.test.ts').scan({ cwd: directoryPath })) {
      const absolutePath = resolve(directoryPath, relativePath);
      if (absolutePath.includes(`${sep}node_modules${sep}`)) continue;
      if (isFastLaneTest(absolutePath)) testFiles.push(absolutePath);
    }
  }
  testFiles.sort();

  for (const testFile of testFiles) {
    const pending = [testFile];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);

      let owners = reachedFrom.get(current);
      if (owners === undefined) reachedFrom.set(current, (owners = new Set()));
      owners.add(testFile);

      let source = sources.get(current);
      if (source === undefined) sources.set(current, (source = await Bun.file(current).text()));

      walk(parse(source, current), (node) => {
        const specifier = moduleSpecifierOf(node);
        if (specifier === null) return;
        const target = resolveRelativeImport(current, specifier, root);
        if (target !== null) pending.push(target);
      });
    }
  }

  const violations: HotPathViolation[] = [];
  for (const [absolutePath, owners] of [...reachedFrom].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const filePath = relative(root, absolutePath);
    const reached = [...owners].map((owner) => relative(root, owner)).toSorted();
    for (const usage of findBannedUsages(sources.get(absolutePath)!, absolutePath)) {
      violations.push({ ...usage, filePath, reachedFrom: reached });
    }
  }
  return violations;
}

async function main(): Promise<void> {
  // The foundation workspace and each Cinder family, reported from Cinder's root.
  const violations = await findHotPathViolations();
  for (const root of cinderSourceRoots(defaultCinderRoot).slice(1)) {
    const prefix = relative(defaultCinderRoot, root);
    for (const violation of await findHotPathViolations(root)) {
      violations.push({
        ...violation,
        filePath: `${prefix}/${violation.filePath}`,
        reachedFrom: violation.reachedFrom.map((owner) => `${prefix}/${owner}`),
      });
    }
  }
  if (violations.length === 0) {
    process.stdout.write(
      'check-hot-path-tests — OK (no fast-lane test walks a directory, directly or through a helper).\n',
    );
    return;
  }

  process.stderr.write(
    'check-hot-path-tests — the default test lane walks the file tree.\n' +
      'A test that reads a directory is load-sensitive: it passes on a quiet host and times\n' +
      'out on a busy one. Rename it to `<name>.slow.test.ts` (or move the walking tests into\n' +
      'a sibling `*.slow.test.ts`) so it runs in `bun run test:slow`, which CI still gates on.\n\n',
  );
  for (const violation of violations) {
    process.stderr.write(
      `  ${violation.filePath}:${violation.line} — ${violation.name}, reached from ${violation.reachedFrom.join(', ')}\n`,
    );
  }
  process.exit(1);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-hot-path-tests failed:', error);
    process.exit(1);
  });
}
