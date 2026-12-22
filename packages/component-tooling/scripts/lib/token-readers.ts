/**
 * Which design tokens each component's stylesheets read, derived from the CSS so the answer cannot
 * drift from it. The `metadata` task writes the result to `.metadata/token-readers.json`, which a
 * component package exports as `./token-readers`; the Cinder MCP inverts it into each token's
 * `readBy` and serves each component's list as `tokensRead`.
 *
 * A component's stylesheets are everything it draws with:
 *
 * - the `.css` files and the `<style>` blocks of the `.svelte` files in its directory, at any depth
 *   (examples, tests and fixtures excluded);
 * - every stylesheet those `@import`, by a relative path or by the foundation workspace's
 *   `@lostgradient/foundation/components/_name.css` specifier, followed to any depth;
 * - what defines each shared class, `cinder-_name`, the component's markup or script names. A
 *   class is found by parsing the selectors of every foundation stylesheet, never by guessing a
 *   file name from the class, because a partial may define several classes (`_label-value.css`
 *   defines `cinder-_label-text` and `cinder-_value-text`). A class a partial under
 *   `styles/components/` defines brings the whole partial (`_input-frame.css` gives Select,
 *   Textarea and others their disabled fill); a class another foundation stylesheet defines, such
 *   as `cinder-_truncate` in `utilities.css`, brings only the rules that name it.
 *
 * A shared class that no foundation stylesheet defines, and the component does not define itself,
 * fails the build and names the class and the component: the answer would otherwise lose that
 * component's readers without a sound.
 *
 * A token is read when a declaration's value holds `var(--cinder-*)`, with or without a fallback.
 * A token a stylesheet only declares is not a read.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { parse } from 'postcss';

import { declaredComponentDirectories } from './component-meta.ts';
import { tokenReadersMetadataPath } from './metadata-files.ts';

/** What `.metadata/token-readers.json` holds: each component's tokens, sorted, by component id. */
export type TokenReaders = { components: Record<string, string[]> };

/** The foundation workspace's shared partials, from a component package's root. */
function foundationPartialsDirectory(packageRoot: string): string {
  return resolve(packageRoot, '..', 'foundation', 'src', 'styles', 'components');
}

const FOUNDATION_PARTIAL_SPECIFIER = '@lostgradient/foundation/components/';
/** A stylesheet of a Cinder family workspace: `@lostgradient/<family>/components/<dir>/<file>.css`. */
const FAMILY_COMPONENT_SPECIFIER = /^@lostgradient\/([a-z][a-z0-9-]*)\/components\/(.+\.css)$/;
const TOKEN_READ = /var\(\s*(--cinder-[A-Za-z0-9_-]+)/g;
/** A shared class in markup or script: `cinder-_name`, up to a template hole or a quote. */
const PARTIAL_CLASS = /\bcinder-_([a-z][a-z0-9-]*)/g;
/** A shared class in a selector. */
const SELECTOR_CLASS = /\.cinder-_([a-z][a-z0-9-]*)/g;
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/g;
const NOT_COMPONENT_SOURCE =
  /\.(?:test|type-test|test-support|fixture|example|examples|stories)\.[^/]+$/;
const SKIPPED_DIRECTORIES = new Set(['examples', 'node_modules']);

/** Every file under `directory` matching `extension`, skipping tests, examples and fixtures. */
function sourceFiles(directory: string, extension: RegExp): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name) && !entry.name.startsWith('.')) {
        files.push(...sourceFiles(path, extension));
      }
    } else if (extension.test(entry.name) && !NOT_COMPONENT_SOURCE.test(entry.name)) {
      files.push(path);
    }
  }
  return files.toSorted();
}

/** The tokens one stylesheet's text reads, in the order it first reads them. */
function readsOf(css: string, file: string): Set<string> {
  const reads = new Set<string>();
  parse(css, { from: file }).walkDecls((declaration) => {
    for (const match of declaration.value.matchAll(TOKEN_READ)) reads.add(match[1]!);
  });
  return reads;
}

/** The shared classes the selectors of `css` name. */
function classesDefinedIn(css: string, file: string): Set<string> {
  const classes = new Set<string>();
  parse(css, { from: file }).walkRules((rule) => {
    for (const match of rule.selector.matchAll(SELECTOR_CLASS)) classes.add(match[1]!);
  });
  return classes;
}

/** What defines one shared class: whole partials, and the tokens read by rules elsewhere. */
type SharedClassDefinition = { partials: Set<string>; reads: Set<string> };

/**
 * Every shared class the foundation stylesheets under `styles` define, found by parsing their
 * selectors. A class in a partial directly under `components/` whose name starts with `_` is
 * defined by that whole file; a class in any other stylesheet is defined by the rules that name it.
 */
function sharedClassesIn(styles: string): Map<string, SharedClassDefinition> {
  const partials = join(styles, 'components');
  const classes = new Map<string, SharedClassDefinition>();
  for (const file of sourceFiles(styles, /\.css$/)) {
    const wholeFile = dirname(file) === partials && basename(file).startsWith('_');
    parse(readFileSync(file, 'utf8'), { from: file }).walkRules((rule) => {
      for (const match of rule.selector.matchAll(SELECTOR_CLASS)) {
        const definition = classes.get(match[1]!) ?? { partials: new Set(), reads: new Set() };
        classes.set(match[1]!, definition);
        if (wholeFile) {
          definition.partials.add(file);
          continue;
        }
        rule.walkDecls((declaration) => {
          for (const read of declaration.value.matchAll(TOKEN_READ)) definition.reads.add(read[1]!);
        });
      }
    });
  }
  return classes;
}

/** Where the specifiers this module follows resolve: foundation's partials and the family workspaces. */
type StylesheetRoots = { partials: string; families: string };

/**
 * The stylesheets `css` imports that this module follows: relative ones, foundation's partials and
 * a family workspace's stylesheets.
 */
function importsOf(css: string, file: string, roots: StylesheetRoots): string[] {
  const { partials, families } = roots;
  const imports: string[] = [];
  parse(css, { from: file }).walkAtRules('import', (rule) => {
    const specifier = /^\s*(?:url\()?\s*['"]([^'"]+)['"]/.exec(rule.params)?.[1];
    if (specifier === undefined) return;
    const family = FAMILY_COMPONENT_SPECIFIER.exec(specifier);
    const target = specifier.startsWith(FOUNDATION_PARTIAL_SPECIFIER)
      ? join(partials, specifier.slice(FOUNDATION_PARTIAL_SPECIFIER.length))
      : specifier.startsWith('.')
        ? resolve(dirname(file), specifier)
        : family === null
          ? undefined
          : join(families, family[1]!, 'src', 'components', family[2]!);
    if (target !== undefined && existsSync(target)) imports.push(target);
  });
  return imports;
}

/** The tokens read by a stylesheet and by everything it imports, each file once per `seen`. */
function readsOfStylesheet(
  file: string,
  text: string,
  roots: StylesheetRoots,
  seen: Set<string>,
  into: Set<string>,
): void {
  if (seen.has(file)) return;
  seen.add(file);
  for (const token of readsOf(text, file)) into.add(token);
  for (const imported of importsOf(text, file, roots)) {
    readsOfStylesheet(imported, readFileSync(imported, 'utf8'), roots, seen, into);
  }
}

/**
 * The defined shared classes a name in markup stands for: itself, or, for a name that ends in a
 * hyphen because a template hole follows (`cinder-_scroll-fade-inline-${edge}`), every class with
 * that prefix. None when nothing defines it.
 */
function resolveClass(name: string, known: ReadonlyMap<string, SharedClassDefinition>): string[] {
  if (known.has(name)) return [name];
  if (!name.endsWith('-')) return [];
  return [...known.keys()].filter((candidate) => candidate.startsWith(name));
}

/** The tokens the stylesheets of the component `name` in `directory` read, sorted. */
function tokensReadBy(
  name: string,
  directory: string,
  roots: StylesheetRoots,
  shared: ReadonlyMap<string, SharedClassDefinition>,
): string[] {
  const reads = new Set<string>();
  const seen = new Set<string>();
  const classesUsed = new Set<string>();
  const classesOwned = new Set<string>();
  for (const file of sourceFiles(directory, /\.(?:css|svelte|ts)$/)) {
    const text = readFileSync(file, 'utf8');
    if (file.endsWith('.css')) {
      readsOfStylesheet(file, text, roots, seen, reads);
      for (const owned of classesDefinedIn(text, file)) classesOwned.add(owned);
      continue;
    }
    for (const match of text.matchAll(PARTIAL_CLASS)) classesUsed.add(match[1]!);
    if (file.endsWith('.svelte')) {
      for (const block of text.matchAll(STYLE_BLOCK)) {
        readsOfStylesheet(`${file}#style${block.index}`, block[1]!, roots, seen, reads);
        for (const owned of classesDefinedIn(block[1]!, file)) classesOwned.add(owned);
      }
    }
  }
  for (const used of classesUsed) {
    const resolved = resolveClass(used, shared);
    if (resolved.length === 0 && !classesOwned.has(used)) {
      throw new Error(
        `Token readers: the component "${name}" names the shared class cinder-_${used}, which no foundation stylesheet defines. Define it in a stylesheet under components/foundation/src/styles/, or remove it from ${name}.`,
      );
    }
    for (const className of resolved) {
      const definition = shared.get(className)!;
      for (const token of definition.reads) reads.add(token);
      for (const partial of definition.partials) {
        readsOfStylesheet(partial, readFileSync(partial, 'utf8'), roots, seen, reads);
      }
    }
  }
  return [...reads].toSorted();
}

/**
 * The token readers of every component of the package at `packageRoot`, by component id. `partials`
 * is foundation's `styles/components` directory, whose parent holds every shared stylesheet, and
 * `families` the directory holding the family workspaces a stylesheet may import by package name.
 */
export async function buildTokenReaders(
  packageRoot: string,
  partials: string = foundationPartialsDirectory(packageRoot),
  families: string = resolve(packageRoot, '..'),
): Promise<TokenReaders> {
  const shared = sharedClassesIn(dirname(partials));
  const roots = { partials, families };
  const components: Record<string, string[]> = {};
  for (const { directory, name } of declaredComponentDirectories(packageRoot)) {
    components[name] = tokensReadBy(name, directory, roots, shared);
  }
  return { components };
}

/**
 * The token readers of every component Cinder answers for: core's and each family workspace's,
 * by component id and in id order, as one package listed them before the families were extracted.
 */
export function joinTokenReaders(
  families: readonly { ids: readonly string[]; readers: TokenReaders }[],
): TokenReaders {
  const merged = new Map<string, string[]>();
  for (const { ids, readers } of families) {
    const declared = new Set(ids);
    for (const id of ids) {
      if (merged.has(id)) throw new Error(`Duplicate component id: ${id}`);
      if (!Object.hasOwn(readers.components, id)) throw new Error(`Missing token readers: ${id}`);
      const tokens = readers.components[id];
      if (!Array.isArray(tokens) || !tokens.every((token) => typeof token === 'string'))
        throw new Error(`Invalid token readers: ${id}`);
      merged.set(id, tokens);
    }
    for (const id of Object.keys(readers.components)) {
      if (!declared.has(id)) throw new Error(`Undeclared token readers: ${id}`);
    }
  }
  return {
    components: Object.fromEntries(
      [...merged].toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    ),
  };
}

export async function buildCinderTokenReaders(
  coreRoot: string,
  stagedFamilies: ReadonlyMap<string, string> = new Map(),
): Promise<TokenReaders> {
  const { familyPackageRoots } = await import('./component-families.ts');
  const coreIds = declaredComponentDirectories(coreRoot).map(({ name }) => name);
  const core = coreIds.length === 0 ? { components: {} } : await buildTokenReaders(coreRoot);
  return joinTokenReaders([
    { ids: coreIds, readers: core },
    ...familyPackageRoots(coreRoot).map((root) => ({
      ids: declaredComponentDirectories(root).map(({ name }) => name),
      readers: JSON.parse(
        readFileSync(
          stagedFamilies.has(root)
            ? join(stagedFamilies.get(root)!, 'token-readers.json')
            : tokenReadersMetadataPath(root),
          'utf8',
        ),
      ) as TokenReaders,
    })),
  ]);
}
