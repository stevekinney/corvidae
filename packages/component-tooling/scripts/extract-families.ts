/**
 * Splits Cinder's core into workspaces (the Cinder package split: COR-2087 and COR-2088 onward),
 * re-runnably, so a rebase is a re-run of this script and never a hand merge.
 *
 * ```sh
 * bun packages/component-tooling/scripts/extract-families.ts examples --layer 1           # COR-2087, first commit
 * bun packages/component-tooling/scripts/extract-families.ts families --layer 1 --half 1  # COR-2087
 * bun packages/component-tooling/scripts/extract-families.ts families --layer 1 --half 2  # COR-2088
 * bun packages/component-tooling/scripts/extract-families.ts ... --dry-run                # print the plan
 * ```
 *
 * `--layer` counts the way `families.json` does: layer 0 holds tokens, foundation and the tooling,
 * so the first family layer is `--layer 1`. `--half 1` takes the alphabetical first half of the
 * layer, rounded up, and `--half 2` the rest.
 *
 * Every workspace keeps core's layout: a file at `components/core/<path>` moves to
 * `components/<package>/<path>`, so an import between two files of one package never changes. An
 * import that crosses packages names the other package by specifier: `@lostgradient/<family>/
 * components/<path>` for a file under `src/components`, `@lostgradient/<family>/<dir>/<path>` for
 * a module elsewhere under `src`, and `@lostgradient/cinder/...` the same way for a core file the
 * examples import. Each package's `exports` gains the `./<dir>/*` pattern its importers need.
 *
 * The `examples` stage creates `components/examples` (`@lostgradient/examples`), which depends on
 * core and the families and which nothing depends on. It takes every component's `examples/`
 * directory; every test that imports an example or mounts all of them; and every test or fixture
 * of a family of the layer that would need core, or a family extracted after its own, to run,
 * with the tests that import or build those in turn.
 *
 * The `families` stage creates one workspace per selected family with `create-package`'s manifest
 * and moves the family's component directories and the modules `families.json` gives it.
 *
 * A test that reads a file of a workspace its own does not declare, by a relative path or through
 * the `cinderSource` helpers (`lib/cross-package-reads.ts`), names a dependency no manifest holds,
 * so Turborepo cannot know to run it when that file changes. The `examples` stage sends such a test
 * of a layer's family to the examples workspace with the cross-family tests, and the `reads` stage
 * (`bun .../extract-families.ts reads`) does the same for the tests the family workspaces already
 * hold.
 *
 * Both stages then rewrite what pointed at the old places: every relative import, export, dynamic
 * import, `@import` and `mock.module` specifier, resolved where its file was before the move;
 * every package specifier that names a moved file; every path a file builds from
 * `import.meta.dir` (and the like) with literal segments, or with `new URL('<literal>',
 * import.meta.url)`; and every repository-relative mention (`components/core/src/...`) in tracked
 * text files. They write each touched workspace's dependencies from its imports, shard
 * `inherited-key-reads-allowlist.json` entries to the package that now holds their file, run
 * `bun install`, and regenerate core's registries and `families.json`. A second run with the same
 * selection changes nothing.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { join, posix } from 'node:path';
import { parseArgs } from 'node:util';

import { packageManifest } from './create-package.ts';
import {
  type DerivedFamilies,
  FAMILIES_PATH,
  isTestFile,
  REPOSITORY_ROOT,
} from './derive-families.ts';
import { componentsWorkspaceOf, unreadableReads } from './lib/cross-package-reads.ts';

const CORE = 'components/core';
const CORE_PACKAGE = '@lostgradient/cinder';
const EXAMPLES = 'components/examples';
const EXAMPLES_PACKAGE = '@lostgradient/examples';
const SCOPE = '@lostgradient/';
const CODE_FILE = /\.(?:ts|js|mjs|svelte|css)$/;
const TEXT_FILE =
  /\.(?:ts|js|mjs|cjs|svelte|css|json|jsonc|md|toml|ya?ml|html|txt)$|(?:^|\/)\.[a-z]+ignore$/;
const SPECIFIER =
  /(\bfrom\s*|\bimport\s*\(\s*|\bimport\.meta\.resolve\(\s*|\bBun\.resolveSync\(\s*|\bimport\s+|\bexport\s*\*\s*from\s*|@import\s+(?:url\(\s*)?|\bmock\.module\(\s*)(['"])([^'"\n]+)\2/g;
const ALLOWLIST = 'inherited-key-reads-allowlist.json';
/** Files this script never rewrites: the map it reads, the rules, the move scripts. */
const UNREWRITTEN = new Set([
  'packages/component-tooling/families.json',
  'packages/component-tooling/family-rules.json',
  'packages/component-tooling/scripts/extract-families.ts',
  'packages/component-tooling/scripts/move-cinder-tooling.ts',
  'packages/component-tooling/scripts/derive-families.ts',
]);

export type Stage =
  | { kind: 'examples'; layer: number }
  | { kind: 'families'; layer: number; half?: 1 | 2 }
  | { kind: 'reads' };

/** One workspace of the split: core, the examples, or a family. */
interface Workspace {
  /** `core`, `examples`, `tooling`, or the family name. */
  name: string;
  directory: string;
  packageName: string;
  /**
   * The tooling's manifest names each exported file (`./test/css.ts`) instead of a `./<dir>/*`
   * pattern, and this script writes only those entries to it, never its dependencies.
   */
  exactExports?: true;
}

/** `packages/component-tooling`, where `families.json`'s tooling modules live. */
const TOOLING: Workspace = {
  name: 'tooling',
  directory: 'packages/component-tooling',
  packageName: '@lostgradient/component-tooling',
  exactExports: true,
};

interface Plan {
  root: string;
  stage: Stage;
  families: DerivedFamilies;
  /** Every file of the repository before the run (tracked and untracked, not ignored). */
  before: Set<string>;
  /** Old path -> new path for the files this run moves. */
  moves: Map<string, string>;
  /** New path -> old path. */
  origins: Map<string, string>;
  /** The families this run extracts. */
  selected: string[];
  /** Workspaces after the run, by name. */
  workspaces: Map<string, Workspace>;
  /** Files written or rewritten, for formatting. */
  touched: Set<string>;
  /** Subpath patterns each workspace must export (`./components/*`), by workspace name. */
  exportPatterns: Map<string, Set<string>>;
  /** The files (`test/x.ts`, below `src/`) other packages now import from the tooling by name. */
  exactExports: Set<string>;
  log: string[];
}

function git(root: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

/** Tracked files and untracked files Git does not ignore, that exist. */
function repositoryFiles(root: string): string[] {
  return git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(root, path)));
}

function readJson<T>(root: string, path: string): T {
  return JSON.parse(readFileSync(join(root, path), 'utf8')) as T;
}

/** The layer's families in `families.json` order, cut to the half the stage names. */
export function selectFamilies(families: DerivedFamilies, layer: number, half?: 1 | 2): string[] {
  const names = (families.layers[layer] ?? []).filter(
    (name) => families.packages[name]?.kind === 'family',
  );
  if (half === undefined) return names;
  const cut = Math.ceil(names.length / 2);
  return half === 1 ? names.slice(0, cut) : names.slice(cut);
}

/** Which half of its layer `family` is in. */
function halfOf(families: DerivedFamilies, family: string): 1 | 2 {
  const layer = families.packages[family]?.layer ?? 0;
  return selectFamilies(families, layer, 1).includes(family) ? 1 : 2;
}

/** The workspaces on disk: core, the examples when present, and each extracted family. */
function readWorkspaces(root: string, families: DerivedFamilies): Map<string, Workspace> {
  const workspaces = new Map<string, Workspace>([
    ['core', { name: 'core', directory: CORE, packageName: CORE_PACKAGE }],
    ['tooling', TOOLING],
  ]);
  if (existsSync(join(root, EXAMPLES, 'package.json'))) {
    workspaces.set('examples', {
      name: 'examples',
      directory: EXAMPLES,
      packageName: EXAMPLES_PACKAGE,
    });
  }
  for (const [name, entry] of Object.entries(families.packages)) {
    if (entry.kind !== 'family') continue;
    const directory = `components/${name}`;
    if (!existsSync(join(root, directory, 'package.json'))) continue;
    workspaces.set(name, { name, directory, packageName: `${SCOPE}${name}` });
  }
  return workspaces;
}

function workspaceOf(plan: Plan, path: string): Workspace | undefined {
  for (const workspace of plan.workspaces.values()) {
    if (path.startsWith(`${workspace.directory}/`)) return workspace;
  }
  return undefined;
}

/** The owner families.json gives a core path (`src/...`): a family, core, or a shared package. */
function mapOwner(families: DerivedFamilies): (local: string) => string {
  const componentOwner = new Map<string, string>();
  const moduleOwner = new Map<string, string>();
  for (const [name, entry] of Object.entries(families.packages)) {
    for (const component of entry.components) componentOwner.set(component, name);
    // Tokens' and foundation's modules are paths in their own workspaces, not in core.
    if (entry.kind === 'tokens' || entry.kind === 'foundation') continue;
    for (const module of entry.modules) moduleOwner.set(module, name);
  }
  for (const move of families.testMoves) moduleOwner.set(move.file, move.to);
  return (local) => {
    const owner = moduleOwner.get(local);
    if (owner !== undefined) return owner;
    const component = /^src\/components\/([^/]+)\//.exec(local)?.[1];
    return (component !== undefined ? componentOwner.get(component) : undefined) ?? 'core';
  };
}

// ---------------------------------------------------------------------------------------------
// Resolution

const EXTENSIONS = ['', '.ts', '.svelte', '.svelte.ts', '/index.ts', '.js'];

/** The file a relative specifier names from `directory` among `exists`, and the suffix added. */
function resolveFile(
  directory: string,
  specifier: string,
  exists: (path: string) => boolean,
): { path: string; added: string } | undefined {
  const base = posix.normalize(posix.join(directory, specifier.split('?')[0] ?? ''));
  for (const added of EXTENSIONS) {
    if (exists(`${base}${added}`)) return { path: `${base}${added}`, added };
  }
  if (base.endsWith('.js') && exists(base.replace(/\.js$/, '.ts'))) {
    return { path: base.replace(/\.js$/, '.ts'), added: '' };
  }
  return undefined;
}

function relativeSpecifier(fromFile: string, target: string): string {
  const relative = posix.relative(posix.dirname(fromFile), target);
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/**
 * Where a pre-move path is now: a moved file's new path; a directory every file of which moved to
 * one place, that place; anything else unchanged.
 */
function mapPath(plan: Plan, path: string): string {
  const moved = plan.moves.get(path);
  if (moved !== undefined) return moved;
  if (plan.before.has(path)) return path;
  // The directory every family's components once shared has no one new place: the last stage of
  // the split leaves it holding only cross-family tests, which is not where a mention of it points.
  if (path === `${CORE}/src/components`) return path;
  const prefix = `${path}/`;
  let target: string | undefined;
  for (const file of plan.before) {
    if (!file.startsWith(prefix)) continue;
    const to = plan.moves.get(file);
    if (to === undefined) return path;
    const directory = to.slice(0, to.length - (file.length - path.length));
    if (target !== undefined && target !== directory) return path;
    target = directory;
  }
  return target ?? path;
}

/** The package specifier naming `target` (a repository path inside `workspace`). */
function packageSpecifier(plan: Plan, workspace: Workspace, target: string): string | undefined {
  const local = target.slice(workspace.directory.length + 1);
  if (!local.startsWith('src/')) return undefined;
  const rest = local.slice('src/'.length);
  const directory = rest.split('/')[0] ?? '';
  if (!rest.includes('/')) return undefined;
  if (workspace.exactExports === true) {
    plan.exactExports.add(rest);
    return `${workspace.packageName}/${rest}`;
  }
  const patterns = plan.exportPatterns.get(workspace.name) ?? new Set<string>();
  patterns.add(directory);
  plan.exportPatterns.set(workspace.name, patterns);
  return `${workspace.packageName}/${rest}`;
}

/** The repository path a workspace package specifier names, or undefined when it names none. */
function specifierTarget(plan: Plan, specifier: string): string | undefined {
  for (const workspace of plan.workspaces.values()) {
    if (!specifier.startsWith(`${workspace.packageName}/`)) continue;
    const rest = specifier.slice(workspace.packageName.length + 1).split('?')[0] ?? '';
    const directory = rest.split('/')[0] ?? '';
    const manifest = readJson<{ exports?: Record<string, unknown> }>(
      plan.root,
      `${workspace.directory}/package.json`,
    );
    const declared =
      (plan.exportPatterns.get(workspace.name)?.has(directory) ?? false) ||
      Object.hasOwn(manifest.exports ?? {}, `./${directory}/*`);
    if (!declared) return undefined;
    return `${workspace.directory}/src/${rest}`;
  }
  return undefined;
}

/** The workspace holding a (post-move) repository path, when it is one of the split's. */
function holder(plan: Plan, path: string): Workspace | undefined {
  return workspaceOf(plan, path);
}

/**
 * The new text of one specifier written in `file` (at its new path), or undefined to keep it.
 * `importLike` is false for a plain path string, which never becomes a package specifier.
 */
function rewriteSpecifier(
  plan: Plan,
  file: string,
  specifier: string,
  importLike: boolean,
): string | undefined {
  const query = specifier.includes('?') ? specifier.slice(specifier.indexOf('?')) : '';
  const origin = plan.origins.get(file);
  let target: string | undefined;
  let added = '';
  if (specifier.startsWith('.')) {
    const resolved = resolveFile(posix.dirname(origin ?? file), specifier, (path) =>
      plan.before.has(path),
    );
    if (resolved === undefined) return undefined;
    target = mapPath(plan, resolved.path);
    added = resolved.added;
    if (origin === undefined && target === resolved.path) return undefined;
  } else if (importLike && specifier.startsWith(SCOPE)) {
    const named = specifierTarget(plan, specifier);
    if (named === undefined) return undefined;
    const mapped = mapPath(plan, named);
    if (mapped === named) return undefined;
    target = mapped;
  } else {
    return undefined;
  }
  const from = holder(plan, file);
  const to = holder(plan, target);
  if (importLike && from !== undefined && to !== undefined && from.name !== to.name) {
    if (to.name === 'examples') {
      throw new Error(`${file} imports ${target}, but nothing may depend on ${EXAMPLES_PACKAGE}.`);
    }
    const named = packageSpecifier(plan, to, target);
    if (named !== undefined) {
      const next = `${named}${query}`;
      return next === specifier ? undefined : next;
    }
  }
  let next = relativeSpecifier(file, target);
  if (added !== '' && next.endsWith(added)) next = next.slice(0, next.length - added.length);
  next = `${next}${query}`;
  return next === specifier ? undefined : next;
}

const ANCHOR_EXPRESSIONS = [
  'import.meta.dirname',
  'import.meta.dir',
  'dirname(fileURLToPath(import.meta.url))',
];
const escapeRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LITERAL_LIST = String.raw`((?:\s*,\s*'[^'\n]*')+)`;

/** Rewrites `join(anchor, '...')`, `resolve(anchor, '...')` and `new URL('...', import.meta.url)`. */
function rewriteAnchors(plan: Plan, file: string, source: string): string {
  const oldDirectory = posix.dirname(plan.origins.get(file) ?? file);
  const newDirectory = posix.dirname(file);
  let output = source;
  for (const anchor of ANCHOR_EXPRESSIONS) {
    const call = new RegExp(
      String.raw`\b(join|resolve)\(\s*${escapeRegExp(anchor)}${LITERAL_LIST}`,
      'g',
    );
    output = output.replace(call, (whole, _callee: string, literals: string) => {
      const segments = [...literals.matchAll(/'([^'\n]*)'/g)].map((part) => part[1] ?? '');
      const oldTarget = posix.normalize(posix.join(oldDirectory, ...segments));
      const newTarget = mapPath(plan, oldTarget);
      if (posix.normalize(posix.join(newDirectory, ...segments)) === newTarget) return whole;
      if (!plan.before.has(oldTarget) && !hasDirectory(plan, oldTarget)) return whole;
      return whole.replace(literals, `, '${posix.relative(newDirectory, newTarget) || '.'}'`);
    });
  }
  // A template literal that starts at the file's directory: `${import.meta.dir}/../x.svelte`. Only
  // a moved file's is rewritten; one in a file that stays may name a path only to test a predicate
  // over it (`allowCinderTestStyleBlock`), which a move must not change.
  if (!plan.origins.has(file)) {
    return rewriteUrlAnchors(plan, output, oldDirectory, newDirectory);
  }
  output = output.replace(
    /`\$\{import\.meta\.(dir|dirname)\}\/([^`$\n]*)`/g,
    (whole, property: string, path: string) => {
      const oldTarget = posix.normalize(posix.join(oldDirectory, path));
      if (!plan.before.has(oldTarget) && !hasDirectory(plan, oldTarget)) return whole;
      const newTarget = mapPath(plan, oldTarget);
      if (posix.normalize(posix.join(newDirectory, path)) === newTarget) return whole;
      return `\`\${import.meta.${property}}/${posix.relative(newDirectory, newTarget)}\``;
    },
  );
  return rewriteUrlAnchors(plan, output, oldDirectory, newDirectory);
}

/** Rewrites `new URL('../x.css', import.meta.url)`, on one line or wrapped by the formatter. */
function rewriteUrlAnchors(
  plan: Plan,
  source: string,
  oldDirectory: string,
  newDirectory: string,
): string {
  return source.replace(
    /(new URL\(\s*)(['"])(\.{1,2}\/[^'"\n]*)\2(,\s*import\.meta\.url)/g,
    (whole, opening: string, quote: string, path: string, rest: string) => {
      const oldTarget = posix.normalize(posix.join(oldDirectory, path)).replace(/\/$/, '');
      if (!plan.before.has(oldTarget) && !hasDirectory(plan, oldTarget)) return whole;
      const newTarget = mapPath(plan, oldTarget);
      if (posix.normalize(posix.join(newDirectory, path)).replace(/\/$/, '') === newTarget)
        return whole;
      let relative = posix.relative(newDirectory, newTarget);
      if (!relative.startsWith('.')) relative = `./${relative}`;
      if (path.endsWith('/')) relative = `${relative}/`;
      return `${opening}${quote}${relative}${quote}${rest}`;
    },
  );
}

const directoryCache = new Map<string, boolean>();
function hasDirectory(plan: Plan, path: string): boolean {
  let known = directoryCache.get(path);
  if (known === undefined) {
    const prefix = `${path}/`;
    known = [...plan.before].some((file) => file.startsWith(prefix));
    directoryCache.set(path, known);
  }
  return known;
}

/** Rewrites every specifier and anchored path of one code file. */
function rewriteFile(plan: Plan, file: string): void {
  if (UNREWRITTEN.has(file)) return;
  const source = readFileSync(join(plan.root, file), 'utf8');
  let text = source.replace(
    SPECIFIER,
    (whole, prefix: string, quote: string, specifier: string) => {
      const next = rewriteSpecifier(plan, file, specifier, true);
      return next === undefined ? whole : `${prefix}${quote}${next}${quote}`;
    },
  );
  text = rewriteAnchors(plan, file, text);
  if (text !== source) {
    writeFileSync(join(plan.root, file), text);
    plan.touched.add(file);
  }
}

/**
 * A repository-relative path. Not `cinder/components/core/...`, which names a file by the
 * repository's published name, in the layout of another checkout.
 */
const REPOSITORY_PATH =
  /(?<!\bcinder\/)components\/[a-z][a-z0-9-]*\/(?:src|scripts)\/[\w.@/-]*[\w@-]/g;
/**
 * Display data, not a reference to a file: the paths an `ApprovalCard` example lists in
 * `filesTouched` are what the card renders, whatever files exist. A mention is display data when the
 * nearest `filesTouched` before it has no closing bracket between it and the mention.
 */
function isDisplayData(source: string, offset: number): boolean {
  const property = source.lastIndexOf('filesTouched', offset);
  return property !== -1 && !source.slice(property, offset).includes(']');
}

/**
 * Rewrites each repository-relative mention of a moved path in a text file, other than a path
 * written as display data.
 */
function rewriteMentions(plan: Plan, file: string): void {
  // A criteria ledger records the paths as they were when its evidence was gathered, and the
  // coordinator's tests and fixtures name paths as the examples of a simulated diff, not as files.
  if (
    UNREWRITTEN.has(file) ||
    file.startsWith('documentation/criteria-ledger/') ||
    file.startsWith('scripts/chef/')
  ) {
    return;
  }
  const source = readFileSync(join(plan.root, file), 'utf8');
  if (!source.includes('components/')) return;
  const text = source.replace(REPOSITORY_PATH, (path, offset: number) => {
    if (isDisplayData(source, offset)) return path;
    // A path into core's component source that names no file now (an earlier layer moved it): the
    // one workspace that holds a component file of that name after the run.
    const stale = /^components\/core\/src\/components\/([^/]+\/[\w.@/-]*[\w@-])$/.exec(path);
    if (stale !== null && !plan.before.has(path) && !hasDirectory(plan, path)) {
      let holders = holdersCache.get(plan);
      if (holders === undefined) {
        holders = componentFileHolders(plan);
        holdersCache.set(plan, holders);
      }
      const heldAt = holders.get(stale[1] as string);
      if (heldAt !== undefined) return heldAt;
    }
    // The longest prefix that names a file or directory.
    for (let candidate = path; candidate.includes('/'); candidate = posix.dirname(candidate)) {
      if (!plan.before.has(candidate) && !hasDirectory(plan, candidate)) continue;
      const mapped = mapPath(plan, candidate);
      return mapped === candidate ? path : `${mapped}${path.slice(candidate.length)}`;
    }
    return path;
  });
  if (text !== source) {
    writeFileSync(join(plan.root, file), text);
    plan.touched.add(file);
  }
}

const MARKDOWN_LINK = /(\]\()(\.{1,2}\/[^)#\s]+)([^)]*\))/g;

const COMPONENT_FILE = /(?:^|\/)src\/components\/([^/]+\/.+)$/;

/** Each Cinder component file after the run, by `<id>/<file>`: its one holder, else undefined. */
function componentFileHolders(plan: Plan): Map<string, string | undefined> {
  const holders = new Map<string, string | undefined>();
  for (const path of plan.before) {
    const after = plan.moves.get(path) ?? path;
    const match = /^components\/[^/]+\/src\/components\/([^/]+\/.+)$/.exec(after);
    if (match === null) continue;
    const key = match[1] as string;
    holders.set(key, holders.has(key) ? undefined : after);
  }
  return holders;
}

const holdersCache = new WeakMap<Plan, Map<string, string | undefined>>();

/**
 * Rewrites each relative Markdown link (`](../button/README.md)`) of a document, moved or not,
 * that names a file this run moves, so it reaches the file from the document's new place. A link
 * that named no file before the run, but whose `src/components/<id>/<file>` tail one workspace
 * holds now (a link to a component an earlier layer moved), is pointed there too.
 */
function rewriteMarkdownLinks(plan: Plan, file: string): void {
  if (!file.endsWith('.md') || file.startsWith('documentation/criteria-ledger/')) return;
  const source = readFileSync(join(plan.root, file), 'utf8');
  const oldDirectory = posix.dirname(plan.origins.get(file) ?? file);
  const newDirectory = posix.dirname(file);
  const text = source.replace(MARKDOWN_LINK, (whole, open: string, link: string, rest: string) => {
    const oldTarget = posix.normalize(posix.join(oldDirectory, link));
    let newTarget: string;
    if (plan.before.has(oldTarget)) {
      newTarget = plan.moves.get(oldTarget) ?? oldTarget;
    } else {
      const tail = COMPONENT_FILE.exec(oldTarget);
      if (tail === null) return whole;
      let holders = holdersCache.get(plan);
      if (holders === undefined) {
        holders = componentFileHolders(plan);
        holdersCache.set(plan, holders);
      }
      const heldAt = holders.get(tail[1] as string);
      if (heldAt === undefined) return whole;
      newTarget = heldAt;
    }
    if (posix.normalize(posix.join(newDirectory, link)) === newTarget) return whole;
    let relative = posix.relative(newDirectory, newTarget);
    if (!relative.startsWith('.')) relative = `./${relative}`;
    return `${open}${relative}${rest}`;
  });
  if (text !== source) {
    writeFileSync(join(plan.root, file), text);
    plan.touched.add(file);
  }
}

// ---------------------------------------------------------------------------------------------
// Planning

/** The files of a stage's selection, as core-local paths (`src/...`). */
function filesUnder(plan: Plan, directory: string): string[] {
  return [...plan.before].filter((path) => path.startsWith(`${directory}/`));
}

function coreLocal(path: string): string {
  return path.slice(CORE.length + 1);
}

/** The relative imports of a core file, as core-local paths of files in the tree. */
function localImports(plan: Plan, local: string, content: string): string[] {
  const targets: string[] = [];
  for (const match of content.matchAll(SPECIFIER)) {
    const specifier = match[3] ?? '';
    if (!specifier.startsWith('.')) continue;
    const resolved = resolveFile(posix.dirname(`${CORE}/${local}`), specifier, (path) =>
      plan.before.has(path),
    );
    if (resolved !== undefined && resolved.path.startsWith(`${CORE}/`)) {
      targets.push(coreLocal(resolved.path));
    }
  }
  return targets;
}

const STRING_PATH = /(['"`])(\.{1,2}\/[^'"`\n$*{}]+)\1/g;

/** Core-local files a file names by a relative path string (a test that builds a fixture). */
function namedFiles(plan: Plan, local: string, content: string): string[] {
  const named: string[] = [];
  for (const match of content.matchAll(STRING_PATH)) {
    const target = posix.normalize(posix.join(posix.dirname(`${CORE}/${local}`), match[2] ?? ''));
    if (plan.before.has(target)) named.push(coreLocal(target));
  }
  return named;
}

/**
 * Whether a path a file of family `home` (still in core) reads belongs to what the family will
 * hold or depend on: its own files, a family it declares, or anything outside core's component
 * source. Core's own files are not: a family cannot depend on core.
 */
function readableFrom(
  plan: Plan,
  home: string,
  ownerOf: (local: string) => string,
  testDependencies: ReadonlySet<string> = new Set(),
): (path: string) => boolean {
  // Its runtime dependencies, and the families its own tests and fixtures import, which its
  // manifest declares as development dependencies.
  const declared = new Set([
    ...(plan.families.packages[home]?.dependencies ?? []),
    ...testDependencies,
  ]);
  return (path) => {
    // Core's own root and `src` are the root of whichever package the file moves into.
    if (path === CORE || path === `${CORE}/src`) return true;
    if (!path.startsWith(`${CORE}/`)) {
      // A family extracted earlier, or another workspace: readable only when declared. The shared
      // partials and tokens every family may read.
      const workspace = componentsWorkspaceOf(path);
      return (
        workspace === undefined ||
        workspace === home ||
        declared.has(workspace) ||
        ['foundation', 'tokens'].includes(workspace)
      );
    }
    const acceptable = (owner: string): boolean =>
      owner === home ||
      declared.has(owner) ||
      !['core', ...Object.keys(plan.families.packages)].includes(owner);
    if (plan.before.has(path)) return acceptable(ownerOf(coreLocal(path)));
    if (!hasDirectory(plan, path)) return true;
    // A directory read: what the family will hold is every file under it, each by its own owner.
    for (const file of plan.before) {
      if (file.startsWith(`${path}/`) && !acceptable(ownerOf(coreLocal(file)))) return false;
    }
    return true;
  };
}

/**
 * The reads stage's moves: each test of a family workspace that reads a file of a workspace the
 * family does not declare moves to the examples workspace, which depends on every family through
 * core and so may read any of them. The planner of the examples stage applies the same rule to a
 * family's tests while they are still in core.
 */
function planReads(plan: Plan): void {
  for (const workspace of plan.workspaces.values()) {
    if (plan.families.packages[workspace.name]?.kind !== 'family') continue;
    const manifest = readJson<Manifest>(plan.root, `${workspace.directory}/package.json`);
    const declared = new Set(
      Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
        .filter((name) => name.startsWith(SCOPE))
        .map((name) => name.slice(SCOPE.length)),
    );
    for (const file of plan.before) {
      if (!file.startsWith(`${workspace.directory}/src/`) || !isTestFile(file)) continue;
      if (!CODE_FILE.test(file)) continue;
      const reads = unreadableReads(readFileSync(join(plan.root, file), 'utf8'), file, (path) => {
        const target = componentsWorkspaceOf(path);
        return target === undefined || target === workspace.name || declared.has(target);
      });
      if (reads.length === 0) continue;
      plan.moves.set(file, `${EXAMPLES}/${file.slice(workspace.directory.length + 1)}`);
      plan.log.push(`${file}: reads ${reads.join(', ')}`);
    }
  }
}

/**
 * The examples stage's moves: every `examples/` directory of a core component; every test that
 * imports an example or mounts them all; and each test or fixture of the layer's families that
 * needs core, or a family extracted after its own, with the tests that import or build it.
 */
function planExamples(plan: Plan, layer: number): void {
  const { families } = plan;
  const ownerOf = mapOwner(families);
  const core = filesUnder(plan, CORE).map(coreLocal);
  const contents = new Map<string, string>();
  const read = (local: string) => {
    let text = contents.get(local);
    if (text === undefined) {
      text = CODE_FILE.test(local) ? readFileSync(join(plan.root, CORE, local), 'utf8') : '';
      contents.set(local, text);
    }
    return text;
  };
  const moving = new Set<string>();
  for (const local of core) {
    if (/^src\/components\/[^/]+\/examples\//.test(local)) moving.add(local);
    else if (CODE_FILE.test(local) && read(local).includes('describeExampleMounts('))
      moving.add(local);
  }
  const layerFamilies = new Set(selectFamilies(families, layer));
  const testDependencyCache = new Map<string, Set<string>>();
  const testDependenciesOf = (home: string): Set<string> => {
    let found = testDependencyCache.get(home);
    if (found === undefined) {
      found = new Set<string>();
      for (const local of core) {
        if (!isTestFile(local) || !CODE_FILE.test(local) || ownerOf(local) !== home) continue;
        for (const target of localImports(plan, local, read(local))) {
          const owner = ownerOf(target);
          if (owner !== home && families.packages[owner]?.kind === 'family') found.add(owner);
        }
        // A family already extracted is imported by its package name.
        for (const match of read(local).matchAll(/['"]@lostgradient\/([a-z0-9-]+)[/'"]/g)) {
          const name = match[1] ?? '';
          if (name !== home && families.packages[name]?.kind === 'family') found.add(name);
        }
      }
      testDependencyCache.set(home, found);
    }
    return found;
  };
  const extractedAfter = (needed: string, family: string): boolean => {
    if (needed === 'core') return true;
    const entry = families.packages[needed];
    if (entry === undefined || entry.kind !== 'family') return false;
    if (entry.layer !== layer) return entry.layer > layer;
    return halfOf(families, needed) > halfOf(families, family);
  };
  for (const local of core) {
    if (!isTestFile(local) || !CODE_FILE.test(local)) continue;
    const component = /^src\/components\/([^/]+)\//.exec(local)?.[1];
    // A test of the component's directory, whether the map gives it to the family or to core; or a
    // test elsewhere (`src/test/`) that the map gives a family as one of its modules.
    const family =
      component === undefined
        ? ownerOf(local)
        : ownerOf(`src/components/${component}/${component}.svelte`);
    const home = families.packages[family]?.kind === 'family' ? family : undefined;
    if (home === undefined || !layerFamilies.has(home)) continue;
    // What it needs: the owner of every source module it reaches through test files.
    const seen = new Set([local]);
    const queue = [local];
    let needsLater = false;
    while (queue.length > 0 && !needsLater) {
      const file = queue.shift() as string;
      const text = read(file);
      if (/(['"])@lostgradient\/cinder(?:\/[^'"]*)?\1/.test(text)) needsLater = true;
      // A path it reads that its family will not hold or depend on is a dependency no manifest
      // declares: only the examples workspace may read across families.
      const readable = readableFrom(plan, home, ownerOf, testDependenciesOf(home));
      if (unreadableReads(text, `${CORE}/${file}`, readable, { skipImports: true }).length > 0) {
        needsLater = true;
      }
      for (const target of localImports(plan, file, text)) {
        if (seen.has(target)) continue;
        seen.add(target);
        const owner = ownerOf(target);
        // A test file of its own family is followed; any file core keeps is a need of core.
        if (isTestFile(target) && owner === home) {
          queue.push(target);
        } else if (owner !== home && extractedAfter(owner, home)) {
          needsLater = true;
        }
      }
    }
    if (needsLater) moving.add(local);
  }
  // A test the derivation sends to core (families.json testMoves) whose component directory moves
  // in this layer: the families stage cannot move the directory whole while it holds the test, so
  // it comes here even when what it needs is reached only through a path it builds
  // (`code-block.bundle.test.ts` bundles a fixture that imports Cinder's root).
  const known = new Set(core);
  for (const move of families.testMoves) {
    if (move.to !== 'core' || !known.has(move.file)) continue;
    const component = /^src\/components\/([^/]+)\//.exec(move.file)?.[1];
    if (component === undefined) continue;
    if (layerFamilies.has(ownerOf(`src/components/${component}/${component}.svelte`))) {
      moving.add(move.file);
    }
  }
  // The stage past the last family layer (`--layer 9`) empties core's `src/components`: what is
  // left there is a test of several families at once (no component directory remains to hold
  // it), so it joins the examples workspace beside the other cross-family tests.
  if (layer >= families.layers.length - 1) {
    for (const local of core) {
      if (local.startsWith('src/components/')) moving.add(local);
    }
  }
  // The tests that import or build a moving file move with it, to a fixpoint.
  let grew = true;
  while (grew) {
    grew = false;
    for (const local of core) {
      if (moving.has(local) || !CODE_FILE.test(local) || !isTestFile(local)) continue;
      const text = read(local);
      const reaches = [...localImports(plan, local, text), ...namedFiles(plan, local, text)];
      if (reaches.some((target) => moving.has(target))) {
        moving.add(local);
        grew = true;
      }
    }
    // A fixture declaration (`<component>-fixtures.ts`) names its hosts relative to itself, so
    // every host it names moves with it.
    for (const local of moving) {
      if (!local.endsWith('-fixtures.ts')) continue;
      for (const target of namedFiles(plan, local, read(local))) {
        if (moving.has(target) || !target.startsWith('src/') || !isTestFile(target)) continue;
        moving.add(target);
        grew = true;
      }
    }
  }
  for (const local of [...moving].toSorted()) {
    plan.moves.set(`${CORE}/${local}`, `${EXAMPLES}/${local}`);
  }
}

/** The families stage's moves: each selected family's component directories and modules. */
function planFamilies(plan: Plan): void {
  const { families } = plan;
  // A file the derivation sends to core stays in core, so a component directory holding one
  // cannot move whole: the examples stage takes those first.
  const toCore = new Set(
    families.testMoves.filter((move) => move.to === 'core').map((move) => move.file),
  );
  for (const name of plan.selected) {
    const entry = families.packages[name];
    if (entry === undefined) throw new Error(`families.json has no package "${name}".`);
    for (const component of entry.components) {
      for (const path of filesUnder(plan, `${CORE}/src/components/${component}`)) {
        if (toCore.has(coreLocal(path))) {
          throw new Error(
            `${path} belongs to core (families.json testMoves), but its component moves to ${name}; run the examples stage first.`,
          );
        }
        plan.moves.set(path, `components/${name}/${coreLocal(path)}`);
      }
    }
    for (const module of entry.modules) {
      const from = `${CORE}/${module}`;
      if (plan.before.has(from)) plan.moves.set(from, `components/${name}/${module}`);
    }
  }
  // A module `families.json` gives the tooling that is still in core (one written after the
  // tooling moved, COR-2079) would make a family's test import core, a cycle; it joins the tooling.
  for (const module of families.packages['tooling']?.modules ?? []) {
    const from = `${CORE}/${module}`;
    if (plan.before.has(from)) plan.moves.set(from, `${TOOLING.directory}/${module}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Scaffolding and manifests

type Manifest = {
  name: string;
  description?: string;
  exports?: Record<string, unknown>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
};

const TOOLING_SCRIPTS = '../../packages/component-tooling/scripts';

function writeText(plan: Plan, path: string, text: string): void {
  const absolute = join(plan.root, path);
  if (existsSync(absolute) && readFileSync(absolute, 'utf8') === text) return;
  mkdirSync(join(absolute, '..'), { recursive: true });
  writeFileSync(absolute, text);
  plan.touched.add(path);
}

const TSCONFIG = `{
  "extends": "@lostgradient/typescript/browser.json",
  "compilerOptions": {
    "types": ["bun"]
  },
  "include": ["src", "../../packages/component-tooling/src/test/jest-dom-matchers.d.ts"],
  "exclude": ["node_modules", "coverage", "fixtures", "**/build/**"]
}
`;
const TSCONFIG_BROWSER = `{
  "extends": "@lostgradient/typescript/browser.json",
  "include": ["src"]
}
`;
const BUNFIG = `[loader]
".md" = "text"

[run]
bun = true

[test]
preload = ["${TOOLING_SCRIPTS}/preload.ts"]
`;
// An ambient declaration applies only to the program that contains it, so each workspace that
// type-checks Cinder source (its own or core's, as a `workspace:*` dependency) repeats core's.
const AMBIENT = `// Svelte 5 ambient types for \`.svelte\` module resolution under plain tsc.
declare module '*.svelte' {
  import type { Component } from 'svelte';
  const component: Component<Record<string, unknown>>;
  export default component;
}

// TypeScript 6 defaults \`noUncheckedSideEffectImports\` to true, so the per-component
// \`import './x.css'\` statements this program reaches need a declaration to resolve against. A
// wildcard ambient module satisfies the check without any file-existence test, so a mistyped
// stylesheet path still type-checks.
declare module '*.css' {}

// The fixture bundler imports JPEGs as browser asset URLs.
declare module '*.jpg' {
  const url: string;
  export default url;
}
`;

/** The manifest of the examples workspace, before its dependencies are computed. */
function examplesManifest(): Manifest {
  return {
    name: EXAMPLES_PACKAGE,
    private: true,
    description:
      "Every Cinder component's examples, and the tests and fixtures that mount components of more than one family. It depends on Cinder and its families; nothing depends on it.",
    type: 'module',
    // The playground loads named examples by specifier (`@lostgradient/examples/components/…`).
    exports: { '.': './src/index.ts', './components/*': './src/components/*' },
    scripts: {
      lint: `oxlint --deny-warnings --type-aware --tsconfig ./tsconfig.json src && bun ../../scripts/check-inherited-key-reads.ts`,
      typecheck:
        'svelte-check --workspace . --tsconfig ./tsconfig.browser.json --fail-on-warnings && svelte-check --workspace . --tsconfig ./tsconfig.json --fail-on-warnings',
      test: "TZ=UTC LANG=en_US.UTF-8 bun ../../scripts/bun-test-junit.ts --conditions browser --conditions svelte --parallel=4 --path-ignore-patterns='**/*.slow.test.ts' --path-ignore-patterns='**/*.integration.test.ts' src",
      'test:slow':
        'TZ=UTC LANG=en_US.UTF-8 bun ../../scripts/bun-test-selected.ts --conditions browser --conditions svelte .slow.test.ts .integration.test.ts',
      'lint:fix': 'oxlint --deny-warnings --fix --type-aware --tsconfig ./tsconfig.json src',
    },
    dependencies: {},
    devDependencies: {},
    sideEffects: ['**/*.css'],
  };
}

/** Whether the files this run moves into `directory` include a fast test and a slow one. */
function testLanes(plan: Plan, directory: string): { fast: boolean; slow: boolean } {
  const tests = [...plan.moves.values()].filter(
    (path) => path.startsWith(`${directory}/`) && path.endsWith('.test.ts'),
  );
  const isSlow = (path: string) => /\.(?:slow|integration)\.test\.ts$/.test(path);
  return { fast: tests.some((path) => !isSlow(path)), slow: tests.some(isSlow) };
}

/**
 * A family's manifest: `create-package`'s, with the metadata task and the checks core ran. A test
 * lane the family has no test for gets no script, since `bun test` fails when it finds none.
 */
function familyManifest(name: string, lanes: { fast: boolean; slow: boolean }): Manifest {
  const manifest = packageManifest(name) as Manifest;
  const scripts = manifest.scripts ?? {};
  const testScripts: Record<string, string> = {
    ...(lanes.fast ? { test: scripts['test'] ?? '' } : {}),
    ...(lanes.slow ? { 'test:slow': scripts['test:slow'] ?? '' } : {}),
  };
  return {
    ...manifest,
    exports: {
      '.': (manifest.exports ?? {})['.'],
      './styles': './src/styles/index.css',
      './*/schema': './.metadata/*/schema.json',
      './*/variables': './.metadata/*/variables.json',
      './*/examples': './.metadata/*/examples.json',
      './*/constraints': './.metadata/*/constraints.json',
      './components/*.ts': modulePattern('components'),
      './components/*': './src/components/*',
    },
    scripts: {
      types: scripts['types'] ?? '',
      metadata: `bun ${TOOLING_SCRIPTS}/generate-component-artifacts.ts --package-root .`,
      lint: `${scripts['lint']} && bun ${TOOLING_SCRIPTS}/generate-component-artifacts.ts --package-root . --check && bun ${TOOLING_SCRIPTS}/check-cross-package-reads.ts`,
      typecheck:
        'svelte-check --workspace . --tsconfig ./tsconfig.browser.json --fail-on-warnings && svelte-check --workspace . --tsconfig ./tsconfig.json --fail-on-warnings',
      ...testScripts,
      'lint:fix': scripts['lint:fix'] ?? '',
    },
  };
}

/**
 * Brings a workspace's test scripts, and the commands its README lists, in line with the tests it
 * holds after a move: a lane with no test gets no script (`bun test` fails when it finds none),
 * and a lane with one gets the script every workspace of the split shares.
 */
function syncTestScripts(plan: Plan, workspace: Workspace): void {
  const path = `${workspace.directory}/package.json`;
  const manifest = readJson<Manifest>(plan.root, path);
  const tests = [
    ...new Bun.Glob('src/**/*.test.ts').scanSync({ cwd: join(plan.root, workspace.directory) }),
  ];
  const isSlow = (file: string) => /\.(?:slow|integration)\.test\.ts$/.test(file);
  const lanes = { fast: tests.some((file) => !isSlow(file)), slow: tests.some(isSlow) };
  const shared = examplesManifest().scripts ?? {};
  const scripts: Record<string, string> = {};
  for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
    if (name === 'test' && !lanes.fast) continue;
    if (name === 'test:slow' && !lanes.slow) continue;
    scripts[name] = command;
    if (name === 'test' && lanes.slow && manifest.scripts?.['test:slow'] === undefined) {
      scripts['test:slow'] = shared['test:slow'] ?? '';
    }
  }
  if (lanes.fast && scripts['test'] === undefined) scripts['test'] = shared['test'] ?? '';
  if (lanes.slow && scripts['test:slow'] === undefined) {
    scripts['test:slow'] = shared['test:slow'] ?? '';
  }
  manifest.scripts = scripts;
  writeText(plan, path, `${JSON.stringify(manifest, null, 2)}\n`);
  const readme = `${workspace.directory}/README.md`;
  if (existsSync(join(plan.root, readme))) {
    const text = readFileSync(join(plan.root, readme), 'utf8');
    const updated = text.replace(
      /```bash\n(?:bun run [^\n]+\n)+```/,
      readmeCommands(lanes).slice(readmeCommands(lanes).indexOf('```bash')).trimEnd(),
    );
    writeText(plan, readme, updated);
  }
}

/**
 * The files of a new family workspace, as `[path below the workspace, content]`: what the
 * `families` stage writes, for `create-component.ts` to write for a component with no family yet.
 * The family's entries name the component's barrel; its stylesheet entry starts empty, since a
 * new component has no stylesheet until it is written.
 */
export function familyScaffoldFiles(
  name: string,
  components: readonly string[],
  generated: readonly { path: string; content: string }[] = [],
): { path: string; content: string }[] {
  const lanes = { fast: true, slow: false };
  const workspace: Workspace = {
    name,
    directory: `components/${name}`,
    packageName: `${SCOPE}${name}`,
  };
  const others = [
    { path: 'tsconfig.json', content: TSCONFIG },
    { path: 'tsconfig.browser.json', content: TSCONFIG_BROWSER },
    { path: 'bunfig.toml', content: BUNFIG },
    { path: 'src/ambient.d.ts', content: AMBIENT },
    { path: 'README.md', content: familyReadme(workspace, components, lanes) },
    {
      path: 'src/index.ts',
      content: `/** The components of \`${workspace.packageName}\`, which \`${CORE_PACKAGE}\` re-exports from its root. */\n${components
        .toSorted()
        .map(
          (component) =>
            `export { default as ${pascalName(component)} } from './components/${component}/index.ts';`,
        )
        .join('\n')}\n`,
    },
    {
      path: 'src/styles/index.css',
      content: `/* The stylesheets of \`${workspace.packageName}\`, in Cinder's cascade order. */\n`,
    },
  ];
  // The manifest declares what the workspace's own files and the generated component's import.
  const manifest = {
    ...familyManifest(name, lanes),
    ...scaffoldDependencies(name, [...others, ...generated]),
  };
  return [{ path: 'package.json', content: `${JSON.stringify(manifest, null, 2)}\n` }, ...others];
}

function scaffold(plan: Plan, workspace: Workspace): void {
  const { directory } = workspace;
  if (!existsSync(join(plan.root, directory, 'package.json'))) {
    const manifest =
      workspace.name === 'examples'
        ? examplesManifest()
        : familyManifest(workspace.name, testLanes(plan, directory));
    writeText(plan, `${directory}/package.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  writeText(plan, `${directory}/tsconfig.json`, TSCONFIG);
  writeText(plan, `${directory}/tsconfig.browser.json`, TSCONFIG_BROWSER);
  writeText(plan, `${directory}/bunfig.toml`, BUNFIG);
  writeText(plan, `${directory}/src/ambient.d.ts`, AMBIENT);
  writeText(
    plan,
    `${directory}/README.md`,
    workspace.name === 'examples'
      ? EXAMPLES_README
      : familyReadme(
          workspace,
          plan.families.packages[workspace.name]?.components ?? [],
          testLanes(plan, directory),
        ),
  );
}

/** The README's command list: the scripts the workspace has. */
function readmeCommands(lanes: { fast: boolean; slow: boolean } = { fast: true, slow: true }) {
  const commands = [
    'lint',
    'typecheck',
    ...(lanes.fast ? ['test'] : []),
    ...(lanes.slow ? ['test:slow'] : []),
  ];
  return `## Commands\n\n\`\`\`bash\n${commands.map((name) => `bun run ${name}`).join('\n')}\n\`\`\`\n`;
}

const README_COMMANDS = readmeCommands();

const EXAMPLES_README = `# @lostgradient/examples

Every Cinder component's playground examples, and the tests and fixtures that mount components of more than one family. This private workspace depends on \`@lostgradient/cinder\` and its families; nothing depends on it, so an example may mount any component without making its family depend on another.

## Layout

- \`src/components/<component>/examples/\` holds the component's \`*.example.svelte\` files. Their titles and order stay in \`<component>.examples.json\` beside the component, in the workspace that owns it.
- \`src/components/\` also holds the fixtures, harnesses and tests that mount components outside one family, at the paths they had in Cinder.

The playground, the design-system build, the browser-fixture manifest and Cinder's metadata read examples from here through \`cinderExampleRoots\` in \`packages/component-tooling/scripts/lib/component-families.ts\`. A release of Cinder never shipped example source: its published \`@lostgradient/cinder/<component>/examples\` subpath is the metadata core generates from each component's \`<component>.examples.json\`. \`packages/component-tooling/scripts/extract-families.ts examples\` writes this workspace.

${README_COMMANDS}`;

function familyReadme(
  workspace: Workspace,
  members: readonly string[],
  lanes: { fast: boolean; slow: boolean },
): string {
  const components = members.map((name) => `\`${name}\``).join(', ');
  return `# @lostgradient/${workspace.name}

The Cinder \`${workspace.name}\` family: ${components}. \`@lostgradient/cinder\` depends on this private workspace and re-exports its components; a release of Cinder vendors these sources into its own \`src\`, so the published paths are unchanged. \`packages/component-tooling/scripts/extract-families.ts\` wrote it from \`packages/component-tooling/families.json\`.

${readmeCommands(lanes)}`;
}

const BUILTIN = /^(?:node:|bun:|bun$|\$)/;

function packageNameOf(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/') || BUILTIN.test(specifier))
    return undefined;
  if (specifier.startsWith('#') || specifier.includes(':')) return undefined;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  // Prose a comment quotes after "from" (`from "too large"`) is no package.
  return name !== undefined && PACKAGE_NAME.test(name) ? name : undefined;
}

const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

/** The bare packages a workspace's files import, split by source and test files. */
function importedPackages(
  plan: Plan,
  directory: string,
): { runtime: Set<string>; development: Set<string> } {
  const files = [
    ...new Bun.Glob('src/**/*.{ts,svelte,css}').scanSync({ cwd: join(plan.root, directory) }),
  ];
  return packagesImportedBy(
    files.map((file) => ({
      path: file,
      text: readFileSync(join(plan.root, directory, file), 'utf8'),
    })),
  );
}

/** The bare packages some files import, split by source and test files; a pure read of their text. */
function packagesImportedBy(files: readonly { path: string; text: string }[]): {
  runtime: Set<string>;
  development: Set<string>;
} {
  const runtime = new Set<string>();
  const development = new Set<string>();
  for (const { path, text: source } of files) {
    if (!/\.(?:ts|svelte|css)$/.test(path)) continue;
    // Comments name no import: a block comment, or a line comment's whole line ("the difference
    // from 'stick-to-bottom'" would otherwise read as an import of a package of that name).
    const text = source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
    const target = isTestFile(path) ? development : runtime;
    for (const match of text.matchAll(SPECIFIER)) {
      const name = packageNameOf(match[3] ?? '');
      if (name !== undefined) target.add(name);
    }
  }
  for (const name of runtime) development.delete(name);
  return { runtime, development };
}

function sortRecord(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b)));
}

/** Every range a dependency is declared with across the workspaces this run reads. */
function knownRanges(plan: Plan): Map<string, string> {
  return declaredRanges(
    plan.root,
    [...plan.workspaces.values()].map((workspace) => workspace.packageName),
  );
}

/** Every range the shared workspaces declare, and `workspace:*` for each workspace named. */
function declaredRanges(root: string, workspacePackages: readonly string[]): Map<string, string> {
  const ranges = new Map<string, string>();
  const sources = [
    'components/core',
    'components/foundation',
    'components/tokens',
    'packages/component-tooling',
    'testing/testing',
  ];
  for (const directory of sources) {
    const manifest = readJson<Manifest>(root, `${directory}/package.json`);
    for (const record of [manifest.dependencies, manifest.devDependencies]) {
      for (const [name, range] of Object.entries(record ?? {}))
        if (!ranges.has(name)) ranges.set(name, range);
    }
    ranges.set(manifest.name, 'workspace:*');
  }
  for (const packageName of workspacePackages) ranges.set(packageName, 'workspace:*');
  return ranges;
}

/**
 * The development tools every split workspace's scripts run. `@lostgradient/testing` is not one:
 * a workspace declares it when its tests import it (the bunfig preload reaches it through the
 * tooling).
 */
const TOOL_DEPENDENCIES = [
  '@lostgradient/component-tooling',
  '@lostgradient/typescript',
  '@types/bun',
  'oxlint',
  'oxlint-tsgolint',
  'svelte-check',
  'typescript',
];

/** The package names of the verification workspaces, `testing/*`. */
function verificationWorkspaces(root: string): string[] {
  return [...new Bun.Glob('testing/*/package.json').scanSync({ cwd: root })].map(
    (path) => readJson<Manifest>(root, path).name,
  );
}

/** Writes a split workspace's dependencies from its imports, and its export patterns. */
function writeManifest(
  plan: Plan,
  workspace: Workspace,
  ranges: ReadonlyMap<string, string>,
): void {
  const path = `${workspace.directory}/package.json`;
  const manifest = readJson<Manifest>(plan.root, path);
  const { runtime, development } = importedPackages(plan, workspace.directory);
  runtime.delete(workspace.packageName);
  development.delete(workspace.packageName);
  if (workspace.name === 'examples') {
    // The examples mount components of every family, through core's root.
    runtime.add(CORE_PACKAGE);
  }
  const records = declarationRecords(
    { runtime, development },
    ranges,
    verificationWorkspaces(plan.root),
    workspace.directory,
  );
  manifest.dependencies = records.dependencies;
  manifest.devDependencies = records.devDependencies;
  addExportPatterns(plan, workspace, manifest);
  writeText(plan, path, `${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * The `dependencies` and `devDependencies` a workspace declares for the packages its files import.
 */
function declarationRecords(
  imports: { runtime: Set<string>; development: Set<string> },
  ranges: ReadonlyMap<string, string>,
  verification: readonly string[],
  owner: string,
): { dependencies: Record<string, string>; devDependencies: Record<string, string> } {
  const { runtime, development } = imports;
  // A verification workspace (`testing/*`) is only ever a development dependency, even when a test
  // helper not named as a test (`navigation-bar-test-helpers.ts`) is what imports it.
  for (const name of verification) {
    if (runtime.delete(name)) development.add(name);
  }
  runtime.add('svelte');
  for (const tool of TOOL_DEPENDENCIES) if (!runtime.has(tool)) development.add(tool);
  // A package without its own types (`qrcode`) type-checks through the `@types/` package the
  // workspace it came from declares.
  for (const name of [...runtime, ...development]) {
    const types = `@types/${name.replace(/^@([^/]+)\//, '$1__')}`;
    if (ranges.has(types) && !runtime.has(types)) development.add(types);
  }
  const range = (name: string) => {
    const value = ranges.get(name);
    if (value === undefined)
      throw new Error(`${owner} imports ${name}, which no workspace declares.`);
    return value;
  };
  return {
    dependencies: sortRecord(Object.fromEntries([...runtime].map((name) => [name, range(name)]))),
    // A test may hold an import as text, the fixture of a check that reads source
    // (`import('some-dev-only-package')`). Core declared every package its tests really import, so a
    // test's specifier no workspace declares is such text, not a dependency.
    devDependencies: sortRecord(
      Object.fromEntries(
        [...development].filter((name) => ranges.has(name)).map((name) => [name, range(name)]),
      ),
    ),
  };
}

/**
 * The dependencies a new family's manifest declares for the files `create-component` generates
 * (the component, its test, the family's barrel): read from what those files import, so a
 * template that gains an import gains its declaration.
 */
export function scaffoldDependencies(
  name: string,
  files: readonly { path: string; content: string }[],
  root: string = REPOSITORY_ROOT,
): { dependencies: Record<string, string>; devDependencies: Record<string, string> } {
  const imports = packagesImportedBy(files.map(({ path, content }) => ({ path, text: content })));
  imports.runtime.delete(`${SCOPE}${name}`);
  imports.development.delete(`${SCOPE}${name}`);
  const packageNames = [
    ...new Bun.Glob('{components,testing,packages}/*/package.json').scanSync({ cwd: root }),
  ].map((path) => readJson<Manifest>(root, path).name);
  return declarationRecords(
    imports,
    declaredRanges(root, packageNames),
    verificationWorkspaces(root),
    `components/${name}`,
  );
}

function modulePattern(directory: string) {
  const source = `./src/${directory}/*.ts`;
  return { types: `./.types/src/${directory}/*.d.ts`, svelte: source, default: source };
}

/** Adds the `./<dir>/*` subpath patterns other packages import a workspace's files through. */
function addExportPatterns(plan: Plan, workspace: Workspace, manifest: Manifest): void {
  const patterns = plan.exportPatterns.get(workspace.name);
  if (patterns === undefined || patterns.size === 0) return;
  const exports = { ...manifest.exports };
  const barrel = readFileSync(join(plan.root, CORE, 'src/index.ts'), 'utf8');
  for (const directory of [...patterns].toSorted()) {
    const key = `./${directory}/*`;
    // A family can also supply modules outside components/ that Cinder reexports.
    if (
      plan.families.packages[workspace.name]?.kind === 'family' &&
      barrel.includes(`${workspace.packageName}/${directory}/`)
    ) {
      exports[`${key}.ts`] = modulePattern(directory);
    }
    if (!Object.hasOwn(exports, key)) exports[key] = `./src/${directory}/*`;
  }
  manifest.exports = exports;
}

/**
 * Forgets the subpath patterns of `workspace` that no file imports once the moves are done: a file
 * that imported `@lostgradient/cinder/_internal/x` may itself have moved on to a family, and an
 * export nothing imports only widens the package's surface.
 */
function dropUnimportedPatterns(plan: Plan, workspace: Workspace): void {
  const patterns = plan.exportPatterns.get(workspace.name);
  if (patterns === undefined || patterns.size === 0) return;
  const unimported = new Set(patterns);
  for (const file of repositoryFiles(plan.root)) {
    if (unimported.size === 0) break;
    if (!CODE_FILE.test(file) || file.startsWith('documentation/')) continue;
    const source = readFileSync(join(plan.root, file), 'utf8');
    for (const directory of unimported) {
      if (source.includes(`${workspace.packageName}/${directory}/`)) unimported.delete(directory);
    }
  }
  for (const directory of unimported) patterns.delete(directory);
}

/**
 * Core's manifest: each extracted family is a workspace dependency; a package only a moved
 * family imported (`qrcode`, with its `@types/qrcode`) leaves core; export patterns added.
 */
function writeCoreManifest(plan: Plan): void {
  const path = `${CORE}/package.json`;
  const manifest = readJson<Manifest>(plan.root, path);
  const dependencies = { ...manifest.dependencies };
  const devDependencies = { ...manifest.devDependencies };
  // A package a core test or fixture still imports stays too (the last layer leaves only those).
  const { runtime, development } = importedPackages(plan, CORE);
  const coreImports = new Set([...runtime, ...development]);
  for (const workspace of plan.workspaces.values()) {
    if (['core', 'examples', 'tooling'].includes(workspace.name)) continue;
    dependencies[workspace.packageName] = 'workspace:*';
    const written = readJson<Manifest>(plan.root, `${workspace.directory}/package.json`);
    for (const name of Object.keys(written.dependencies ?? {})) {
      if (name === 'svelte' || name.startsWith('@lostgradient/') || coreImports.has(name)) continue;
      delete dependencies[name];
      delete devDependencies[`@types/${name.replace(/^@([^/]+)\//, '$1__')}`];
    }
  }
  manifest.dependencies = sortRecord(dependencies);
  if (manifest.devDependencies !== undefined) manifest.devDependencies = devDependencies;
  dropUnimportedPatterns(plan, plan.workspaces.get('core') as Workspace);
  addExportPatterns(plan, plan.workspaces.get('core') as Workspace, manifest);
  // The last layer empties core's `src/components`: an export that points into it names nothing.
  if (!existsSync(join(plan.root, CORE, 'src/components'))) {
    manifest.exports = Object.fromEntries(
      Object.entries(manifest.exports ?? {}).filter(
        ([, target]) => typeof target !== 'string' || !target.startsWith('./src/components/'),
      ),
    );
  }
  writeText(plan, path, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Adds the tooling's export entries for the files other packages now import from it by name. */
function writeToolingExports(plan: Plan): void {
  if (plan.exactExports.size === 0) return;
  const path = `${TOOLING.directory}/package.json`;
  const manifest = readJson<Manifest>(plan.root, path);
  const exports = { ...manifest.exports };
  for (const rest of plan.exactExports) exports[`./${rest}`] = `./src/${rest}`;
  manifest.exports = Object.fromEntries(
    Object.entries(exports).toSorted(([a], [b]) => a.localeCompare(b)),
  );
  writeText(plan, path, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Moves each allowlist entry whose file moved to the allowlist of the package that holds it. */
function shardAllowlists(plan: Plan): void {
  // Each workspace's allowlist is read before any is written, so an entry moves once.
  const sources = [...plan.workspaces.values()]
    .filter((workspace) => existsSync(join(plan.root, workspace.directory, ALLOWLIST)))
    .map((workspace) => ({
      directory: workspace.directory,
      allowlist: readJson<{ description: string; entries: { file: string }[] }>(
        plan.root,
        `${workspace.directory}/${ALLOWLIST}`,
      ),
    }));
  const arrivals = new Map<string, { description: string; entries: { file: string }[] }>();
  const kept = new Map<string, { file: string }[]>();
  for (const { directory, allowlist } of sources) {
    for (const entry of allowlist.entries) {
      const target = plan.moves.get(`${directory}/${entry.file}`);
      const workspace = target === undefined ? undefined : holder(plan, target);
      if (target === undefined || workspace === undefined || workspace.directory === directory) {
        kept.set(directory, [...(kept.get(directory) ?? []), entry]);
        continue;
      }
      const arrival = arrivals.get(workspace.directory) ?? {
        description: allowlist.description,
        entries: [],
      };
      arrival.entries.push({ ...entry, file: target.slice(workspace.directory.length + 1) });
      arrivals.set(workspace.directory, arrival);
    }
  }
  if (arrivals.size === 0) return;
  for (const { directory, allowlist } of sources) {
    const entries = [...(kept.get(directory) ?? []), ...(arrivals.get(directory)?.entries ?? [])];
    if (entries.length === allowlist.entries.length && !arrivals.has(directory)) continue;
    writeText(
      plan,
      `${directory}/${ALLOWLIST}`,
      `${JSON.stringify({ ...allowlist, entries }, null, 2)}\n`,
    );
    arrivals.delete(directory);
  }
  for (const [directory, { description, entries }] of arrivals) {
    writeText(
      plan,
      `${directory}/${ALLOWLIST}`,
      `${JSON.stringify({ description, entries }, null, 2)}\n`,
    );
  }
}

const CSS_ORDER = `${CORE}/src/styles/components-css-order.json`;
const CSS_REGION =
  /\/\* <generated:component-imports>[\s\S]*?\*\/([\s\S]*?)\/\* <\/generated:component-imports> \*\//;

/**
 * Records the cascade order of core's generated `components.css` region in
 * `src/styles/components-css-order.json`, by each stylesheet's path from `src/styles` in core, the
 * first time a family leaves core: from then on the registry generator follows that list, wherever
 * a stylesheet's family keeps it.
 */
function recordCssOrder(plan: Plan): void {
  if (existsSync(join(plan.root, CSS_ORDER))) return;
  const css = readFileSync(join(plan.root, CORE, 'src/styles/components.css'), 'utf8');
  const region = CSS_REGION.exec(css)?.[1];
  if (region === undefined) throw new Error('components.css has no generated import region.');
  const order = [...region.matchAll(/@import '([^']+)';/g)].map((match) => match[1] ?? '');
  writeText(plan, CSS_ORDER, `${JSON.stringify(order, null, 2)}\n`);
}

function pascalName(directory: string): string {
  return directory
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/**
 * A new family's own entry points: `src/index.ts` exports each public component (a directory with
 * a barrel and no leading underscore) under its name, and `src/styles/index.css` imports the
 * family's stylesheets in core's cascade order.
 */
function writeFamilyEntries(plan: Plan, workspace: Workspace): void {
  const components = (plan.families.packages[workspace.name]?.components ?? []).toSorted();
  const exported = components.filter(
    (name) =>
      !name.startsWith('_') &&
      existsSync(join(plan.root, workspace.directory, 'src/components', name, 'index.ts')),
  );
  writeText(
    plan,
    `${workspace.directory}/src/index.ts`,
    `/** The components of \`${workspace.packageName}\`, which \`${CORE_PACKAGE}\` re-exports from its root. */\n${exported
      .map(
        (name) => `export { default as ${pascalName(name)} } from './components/${name}/index.ts';`,
      )
      .join('\n')}\n`,
  );
  const order = readJson<string[]>(plan.root, CSS_ORDER);
  const own = order.filter((path) =>
    components.some((name) => path.startsWith(`../components/${name}/`)),
  );
  writeText(
    plan,
    `${workspace.directory}/src/styles/index.css`,
    `/* The stylesheets of \`${workspace.packageName}\`, in Cinder's cascade order. */\n${own
      .map((path) => `@import '${path}';`)
      .join('\n')}\n`,
  );
}

/**
 * The workspace dependencies a rewrite added: each workspace outside this run's own (and not core,
 * whose manifest lists every family) whose files now import an extracted package by specifier gets
 * that package, as a dependency for a source file and a development dependency for a test.
 */
function addRewrittenDependencies(plan: Plan, skipped: ReadonlySet<string>): void {
  const packages = new Set(
    [...plan.workspaces.values()]
      .filter((workspace) => workspace.name !== 'core' && workspace.name !== 'examples')
      .map((workspace) => workspace.packageName),
  );
  const additions = new Map<string, { runtime: Set<string>; development: Set<string> }>();
  for (const file of plan.touched) {
    if (!CODE_FILE.test(file) || !existsSync(join(plan.root, file))) continue;
    const directory = manifestDirectory(plan.root, file);
    if (directory === undefined || skipped.has(directory)) continue;
    const own = readJson<Manifest>(plan.root, `${directory}/package.json`).name;
    const entry = additions.get(directory) ?? { runtime: new Set(), development: new Set() };
    for (const match of readFileSync(join(plan.root, file), 'utf8').matchAll(SPECIFIER)) {
      const name = packageNameOf(match[3] ?? '');
      if (name === undefined || name === own || !packages.has(name)) continue;
      (isTestFile(file) ? entry.development : entry.runtime).add(name);
    }
    additions.set(directory, entry);
  }
  for (const [directory, { runtime, development }] of additions) {
    if (runtime.size === 0 && development.size === 0) continue;
    const path = `${directory}/package.json`;
    const manifest = readJson<Manifest>(plan.root, path);
    const dependencies = { ...manifest.dependencies };
    const devDependencies = { ...manifest.devDependencies };
    for (const name of runtime) {
      dependencies[name] = 'workspace:*';
      delete devDependencies[name];
    }
    for (const name of development) {
      if (!Object.hasOwn(dependencies, name)) devDependencies[name] = 'workspace:*';
    }
    manifest.dependencies = sortRecord(dependencies);
    if (Object.keys(devDependencies).length > 0)
      manifest.devDependencies = sortRecord(devDependencies);
    writeText(plan, path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

const OWNER_RULES = 'documentation/repository/owner-rules.json';

/**
 * Brings each owner rule's `scans` in line with its guard's `SCANNED_DIRECTORIES`, which name each
 * Cinder family workspace (`cinderFamilyDirectories`) and so grow with every extraction.
 */
async function syncOwnerRuleScans(plan: Plan): Promise<void> {
  if (!existsSync(join(plan.root, OWNER_RULES))) return;
  const register = readJson<{ rules: { guard: { script: string } | null; scans?: string[] }[] }>(
    plan.root,
    OWNER_RULES,
  );
  let changed = false;
  for (const rule of register.rules) {
    if (rule.guard === null || rule.scans === undefined) continue;
    const guard = (await import(join(plan.root, rule.guard.script))) as {
      SCANNED_DIRECTORIES?: string[];
    };
    const scans = guard.SCANNED_DIRECTORIES;
    if (scans === undefined || JSON.stringify(scans) === JSON.stringify(rule.scans)) continue;
    rule.scans = [...scans];
    changed = true;
  }
  if (changed) writeText(plan, OWNER_RULES, `${JSON.stringify(register, null, 2)}\n`);
}

/** The directory of the nearest `package.json` above a repository path. */
function manifestDirectory(root: string, file: string): string | undefined {
  for (
    let directory = posix.dirname(file);
    directory !== '.';
    directory = posix.dirname(directory)
  ) {
    if (existsSync(join(root, directory, 'package.json'))) return directory;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Running

function applyMoves(plan: Plan): void {
  for (const [from, to] of plan.moves) {
    if (existsSync(join(plan.root, to))) {
      throw new Error(`${to} already exists; ${from} cannot move there.`);
    }
  }
  for (const [from, to] of plan.moves) {
    mkdirSync(join(plan.root, posix.dirname(to)), { recursive: true });
    renameSync(join(plan.root, from), join(plan.root, to));
  }
  // Remove the directories the moves emptied.
  const directories = new Set<string>();
  for (const from of plan.moves.keys()) {
    // Up to, not including, the workspace's own directory.
    for (
      let directory = posix.dirname(from);
      directory.split('/').length > 2 && directory.startsWith('components/');
      directory = posix.dirname(directory)
    ) {
      directories.add(directory);
    }
  }
  for (const directory of [...directories].toSorted((a, b) => b.length - a.length)) {
    const absolute = join(plan.root, directory);
    if (existsSync(absolute) && readdirSync(absolute).length === 0) rmdirSync(absolute);
  }
}

function run(root: string, command: string[], cwd = root): void {
  const result = Bun.spawnSync(command, { cwd, stdout: 'inherit', stderr: 'inherit' });
  if (result.exitCode !== 0) throw new Error(`${command.join(' ')} exited ${result.exitCode}`);
}

export interface ExtractResult {
  moves: number;
  selected: string[];
  touched: string[];
  log: string[];
}

export async function extract(
  root: string,
  stage: Stage,
  options: { dryRun?: boolean; install?: boolean } = {},
): Promise<ExtractResult> {
  const families = readJson<DerivedFamilies>(root, posix.relative(root, FAMILIES_PATH));
  const before = repositoryFiles(root);
  const plan: Plan = {
    root,
    stage,
    families,
    before: new Set(before),
    moves: new Map(),
    origins: new Map(),
    selected: stage.kind === 'families' ? selectFamilies(families, stage.layer, stage.half) : [],
    workspaces: readWorkspaces(root, families),
    touched: new Set(),
    exportPatterns: new Map(),
    exactExports: new Set(),
    log: [],
  };
  if (stage.kind === 'examples') {
    plan.workspaces.set('examples', {
      name: 'examples',
      directory: EXAMPLES,
      packageName: EXAMPLES_PACKAGE,
    });
    planExamples(plan, stage.layer);
  } else if (stage.kind === 'reads') {
    planReads(plan);
  } else {
    for (const name of plan.selected) {
      plan.workspaces.set(name, {
        name,
        directory: `components/${name}`,
        packageName: `${SCOPE}${name}`,
      });
    }
    planFamilies(plan);
  }
  for (const [from, to] of plan.moves) plan.origins.set(to, from);
  if (options.dryRun === true) {
    for (const [from, to] of plan.moves) plan.log.push(`${from} -> ${to}`);
    return { moves: plan.moves.size, selected: plan.selected, touched: [], log: plan.log };
  }

  const created = stage.kind === 'examples' ? ['examples'] : plan.selected;
  // The workspaces a move empties of a test or fills with one: their manifests follow their files.
  const changed = new Set<string>();
  if (stage.kind === 'reads') {
    changed.add('examples');
    for (const from of plan.moves.keys()) {
      const name = /^components\/([^/]+)\//.exec(from)?.[1];
      if (name !== undefined) changed.add(name);
    }
  }
  if (stage.kind === 'families') recordCssOrder(plan);
  for (const name of created) scaffold(plan, plan.workspaces.get(name) as Workspace);
  applyMoves(plan);

  const after = before.map((path) => plan.moves.get(path) ?? path);
  for (const file of after) {
    if (!existsSync(join(root, file)) || file.includes('node_modules/')) continue;
    if (CODE_FILE.test(file)) rewriteFile(plan, file);
  }
  for (const file of after) {
    if (!existsSync(join(root, file)) || file.includes('node_modules/')) continue;
    if (TEXT_FILE.test(file)) rewriteMentions(plan, file);
    rewriteMarkdownLinks(plan, file);
  }

  const ranges = knownRanges(plan);
  for (const workspace of plan.workspaces.values()) {
    if (workspace.name === 'core' || workspace.exactExports === true) continue;
    if (
      !created.includes(workspace.name) &&
      !changed.has(workspace.name) &&
      !plan.exportPatterns.has(workspace.name)
    ) {
      continue;
    }
    writeManifest(plan, workspace, ranges);
    if (changed.has(workspace.name)) syncTestScripts(plan, workspace);
  }
  writeCoreManifest(plan);
  writeToolingExports(plan);
  shardAllowlists(plan);
  for (const name of created) {
    const workspace = plan.workspaces.get(name) as Workspace;
    if (name === 'examples') {
      writeText(
        plan,
        `${workspace.directory}/src/index.ts`,
        `/**\n * \`${EXAMPLES_PACKAGE}\` holds Cinder's examples and the tests that mount them, and no source\n * module imports it. Its root names the directory that holds each component's \`examples/\` folder.\n */\nexport const examplesComponentsDirectory = new URL('./components/', import.meta.url);\n`,
      );
    } else {
      writeFamilyEntries(plan, workspace);
    }
  }
  addRewrittenDependencies(
    plan,
    new Set([CORE, ...created.map((name) => (plan.workspaces.get(name) as Workspace).directory)]),
  );
  if (options.install !== false) run(root, ['bun', 'install']);
  if (stage.kind === 'families') {
    // Core's root barrel and `components.css` name each moved component by its family's package.
    const registries = posix.relative(root, join(import.meta.dir, 'generate-root-registries.ts'));
    run(root, ['bun', registries]);
    for (const path of ['src/index.ts', 'src/styles/components.css']) {
      plan.touched.add(`${CORE}/${path}`);
    }
    await syncOwnerRuleScans(plan);
  }
  // The moved files are new paths to the derivation, so the family map is derived again from the
  // tree this run left; then every file the run wrote or rewrote is formatted. The derivation lists
  // the tokens workspace's generated outputs among its modules, so they are generated first, as
  // `families.json` on `main` was derived.
  run(root, ['bunx', 'turbo', 'run', 'metadata', '--filter=@lostgradient/tokens']);
  run(root, ['bun', posix.relative(root, join(import.meta.dir, 'derive-families.ts'))]);
  const formatted = [...plan.touched, posix.relative(root, FAMILIES_PATH)].filter((file) =>
    existsSync(join(root, file)),
  );
  run(root, [
    'bunx',
    'prettier',
    '--write',
    '--ignore-unknown',
    '--log-level',
    'warn',
    ...formatted,
  ]);
  return {
    moves: plan.moves.size,
    selected: plan.selected,
    touched: [...plan.touched].toSorted(),
    log: plan.log,
  };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      layer: { type: 'string' },
      half: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'no-install': { type: 'boolean', default: false },
    },
  });
  const kind = positionals[0];
  const layer = Number(values.layer ?? Number.NaN);
  if (
    (kind !== 'reads' && kind !== 'examples' && kind !== 'families') ||
    (kind !== 'reads' && !Number.isInteger(layer))
  ) {
    process.stderr.write(
      'Usage: extract-families.ts <examples|families> --layer <n> [--half 1|2] [--dry-run]\n       extract-families.ts reads [--dry-run]\n',
    );
    return 2;
  }
  const half = values.half === undefined ? undefined : (Number(values.half) as 1 | 2);
  const stage: Stage =
    kind === 'reads'
      ? { kind }
      : kind === 'examples'
        ? { kind, layer }
        : { kind, layer, ...(half === undefined ? {} : { half }) };
  const result = await extract(REPOSITORY_ROOT, stage, {
    dryRun: values['dry-run'],
    install: !values['no-install'],
  });
  if (values['dry-run']) process.stdout.write(`${result.log.join('\n')}\n`);
  process.stdout.write(
    `${result.moves} file(s) moved${result.selected.length > 0 ? ` for ${result.selected.join(', ')}` : ''}; ${result.touched.length} file(s) written.\n`,
  );
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
