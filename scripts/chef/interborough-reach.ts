// Which changed `components/` paths does Interborough never render?
//
// A changed component path normally needs an Interborough capture as its independent witness. A
// component no Interborough source renders can never have one, so the fixture review witnesses it
// instead (owner decision, 2026-12-15, COR-3150). The rule is read from the candidate head's tree
// with `git grep`, and every doubt counts as reached, so the capture requirement stays whenever
// this cannot prove otherwise.
//
// A component directory (`components/<package>/src/components/<slug>/`, and `src/lib/components/`
// for the packages that keep their components there) is reached when a non-test script or Svelte
// file outside it either
//
// - mentions, as a whole word, a name the package barrel (`src/index.ts`) exports from it, or
// - mentions its directory in a path (`…/<slug>/…`), which is how components import each other.
//
// and that file is one of
//
// - a source under `applications/interborough/`, `plugins/` or `packages/`,
// - a source under `components/<package>/src/` outside any component directory (shared utilities
//   and panels), or
// - a source in another component directory that is itself reached, so a component Interborough
//   renders only through another component still counts.
//
// The barrel is skipped as a referencer, because it re-exports every component and reach follows
// from who uses the names. A barrel entry that names a directory by `export *` or an import has no
// name list, so that directory counts as reached, as does every directory of a package with no
// barrel and a directory the head tree no longer holds. A path outside a component directory
// (tokens, utilities, styles, the barrel) is never unreached. Names are matched as words anywhere
// in a file, comments and types included, which can only add reach.
import ts from 'typescript';

import type { Runner } from './process-runner.ts';

const COMPONENT_DIRECTORY = /^(components\/[^/]+\/src)\/((?:lib\/)?components\/[\w-]+)\//;
const SCRIPT = /\.(?:[cm]?[jt]s|svelte)$/;
const TEST_SOURCE = /\.(?:test|test-support|spec|playwright|bench)\.[^/]+$|\/src\/test\//;
const BARREL = /^components\/[^/]+\/src\/index\.ts$/;
const SEED_DIRECTORIES = ['applications/interborough/', 'plugins/', 'packages/'];
const SEARCHED_ROOTS = ['applications/interborough', 'plugins', 'packages', 'components'];
const SCRIPT_EXTENSIONS = ['ts', 'js', 'svelte', 'mts', 'cts', 'mjs', 'cjs'];
// Tests only add output: `classify` leaves them out whatever the search returns.
const SEARCHED_TESTS = ['test', 'test-support', 'spec', 'playwright', 'bench'];

/** The component directory of a path (`components/core/src/components/data-grid`), if it has one. */
export function componentDirectory(path: string): string | undefined {
  const match = COMPONENT_DIRECTORY.exec(path);
  return match === null ? undefined : `${match[1]}/${match[2]}`;
}

/** The `git grep` arguments that list each match at `head`, its patterns read from standard input. */
function referenceSearch(head: string, words: boolean): string[] {
  return [
    'grep',
    '-o',
    '-I',
    ...(words ? ['-w'] : []),
    '-F',
    '-f',
    '-',
    head,
    '--',
    ...SEARCHED_ROOTS.flatMap((root) =>
      SCRIPT_EXTENSIONS.map((extension) => `:(glob)${root}/**/*.${extension}`),
    ),
    ...SEARCHED_TESTS.map((kind) => `:(exclude,glob)**/*.${kind}.*`),
  ];
}

/** The standard input of a search: one pattern per line. */
function referencePatterns(patterns: Iterable<string>): string {
  return [...new Set(patterns)].toSorted().join('\n');
}

/**
 * What a barrel exports from each component directory, keyed by the directory: the names, or
 * `unknown` when it re-exports a directory without a list of names.
 */
function readBarrel(root: string, text: string) {
  const names = new Map<string, string[]>();
  const unknown = new Set<string>();
  const source = ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) && !ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
    const relative = /^\.\/((?:lib\/)?components\/[\w-]+)\//.exec(specifier.text)?.[1];
    if (relative === undefined) continue;
    const directory = `${root}/${relative}`;
    const clause = ts.isExportDeclaration(statement) ? statement.exportClause : undefined;
    if (clause === undefined) {
      unknown.add(directory);
      continue;
    }
    const exported = names.get(directory) ?? [];
    if (ts.isNamespaceExport(clause)) exported.push(clause.name.text);
    else for (const element of clause.elements) exported.push(element.name.text);
    names.set(directory, exported);
  }
  return { names, unknown };
}

type Referencer = { kind: 'seed' } | { kind: 'component'; directory: string } | { kind: 'other' };

function classify(file: string, directory: string): Referencer {
  if (
    !SCRIPT.test(file) ||
    TEST_SOURCE.test(file) ||
    BARREL.test(file) ||
    file.startsWith(`${directory}/`)
  )
    return { kind: 'other' };
  const component = componentDirectory(file);
  if (component !== undefined) return { kind: 'component', directory: component };
  if (/^components\/[^/]+\/src\//.test(file)) return { kind: 'seed' };
  return SEED_DIRECTORIES.some((prefix) => file.startsWith(prefix))
    ? { kind: 'seed' }
    : { kind: 'other' };
}

/**
 * The changed component paths among `paths` that no Interborough source reaches at `head`. Throws
 * when Git cannot answer, so an unreadable tree never reads as unreached.
 */
export function unreachedComponentPaths(
  paths: readonly string[],
  context: { runner: Runner; worktree: string; head: string },
): Set<string> {
  const candidates = paths.filter((path) => componentDirectory(path) !== undefined);
  if (candidates.length === 0) return new Set();
  const { runner, worktree, head } = context;
  const git = (args: string[], input?: string, allowNoMatch = false) => {
    const result = runner(['git', ...args], {
      cwd: worktree,
      ...(input === undefined ? {} : { input }),
    });
    // `git grep` exits 1 with nothing on standard error when nothing matches.
    if (result.code === 0 || (allowNoMatch && result.code === 1 && result.stderr === ''))
      return result.stdout;
    throw new Error(`interborough reach could not read git ${args[0]}`);
  };

  // Every component directory at the head, and what each package's barrel exports from it.
  const directories = new Set<string>();
  const unknown = new Set<string>();
  const names = new Map<string, string[]>();
  for (const entry of git(['ls-tree', '--name-only', '-z', head, 'components/']).split('\0')) {
    if (entry === '') continue;
    const root = `${entry}/src`;
    const found = ['components', 'lib/components'].flatMap((parent) =>
      git(['ls-tree', '-d', '--name-only', '-z', head, `${root}/${parent}/`])
        .split('\0')
        .filter((directory) => directory !== ''),
    );
    for (const directory of found) directories.add(directory);
    if (git(['ls-tree', '--name-only', '-z', head, `${root}/index.ts`]) === '') {
      for (const directory of found) unknown.add(directory);
      continue;
    }
    const barrel = readBarrel(root, git(['show', `${head}:${root}/index.ts`]));
    for (const directory of barrel.unknown) unknown.add(directory);
    for (const [directory, exported] of barrel.names) names.set(directory, exported);
  }
  const slugOf = (directory: string) => directory.slice(directory.lastIndexOf('/') + 1);

  // Walk outward from the changed directories one layer at a time. Two searches name every
  // directory of a layer, and only the directories its still-undecided members depend on join the
  // next, so a change to a few components costs a few searches. A directory is reached once a seed,
  // or a reached directory, references it.
  const reached = new Set<string>();
  const dependsOn = new Map<string, Set<string>>();
  const explored = new Set<string>();
  let layer = new Set(candidates.flatMap((path) => componentDirectory(path) ?? []));
  while (layer.size > 0) {
    const members = [...layer];
    for (const directory of members) {
      explored.add(directory);
      if (unknown.has(directory) || !directories.has(directory)) reached.add(directory);
    }
    const pending = members.filter((directory) => !reached.has(directory));
    const files = new Map<string, Set<string>>();
    const search = (words: boolean, needles: string[], owners: (match: string) => string[]) => {
      if (needles.length === 0) return;
      const output = git(referenceSearch(head, words), referencePatterns(needles), true);
      for (const line of output.split('\n')) {
        const split = line.lastIndexOf(':');
        if (split < 0) continue;
        const prefix = `${head}:`;
        const file = line.slice(line.startsWith(prefix) ? prefix.length : 0, split);
        for (const directory of owners(line.slice(split + 1))) {
          files.set(directory, (files.get(directory) ?? new Set<string>()).add(file));
        }
      }
    };
    const byName = new Map<string, string[]>();
    for (const directory of pending)
      for (const name of names.get(directory) ?? [])
        byName.set(name, [...(byName.get(name) ?? []), directory]);
    search(true, [...byName.keys()], (name) => byName.get(name) ?? []);
    search(
      false,
      pending.map((directory) => `/${slugOf(directory)}/`),
      (match) => pending.filter((directory) => slugOf(directory) === match.slice(1, -1)),
    );
    for (const directory of pending) {
      const depends = dependsOn.get(directory) ?? new Set<string>();
      for (const file of files.get(directory) ?? []) {
        const referencer = classify(file, directory);
        if (referencer.kind === 'seed') reached.add(directory);
        else if (referencer.kind === 'component') depends.add(referencer.directory);
      }
      dependsOn.set(directory, depends);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [directory, depends] of dependsOn) {
        if (reached.has(directory) || ![...depends].some((other) => reached.has(other))) continue;
        reached.add(directory);
        changed = true;
      }
    }
    layer = new Set(
      [...dependsOn]
        .filter(([directory]) => !reached.has(directory))
        .flatMap(([, depends]) => [...depends])
        .filter((directory) => !explored.has(directory)),
    );
  }
  return new Set(
    candidates.filter((path) => {
      const directory = componentDirectory(path);
      return directory !== undefined && !reached.has(directory);
    }),
  );
}
