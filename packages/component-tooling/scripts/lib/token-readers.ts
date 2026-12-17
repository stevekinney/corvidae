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
 * - every shared foundation partial (`styles/components/_name.css`) whose class, `cinder-_name`, the
 *   component's markup or script names, because the partial styles that markup (`_input-frame.css`
 *   gives Select, Textarea and others their disabled fill).
 *
 * A token is read when a declaration's value holds `var(--cinder-*)`, with or without a fallback.
 * A token a stylesheet only declares is not a read.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { parse } from 'postcss';

import { discoverComponentDirectories } from '../discover-component-directories.ts';

/** What `.metadata/token-readers.json` holds: each component's tokens, sorted, by component id. */
export type TokenReaders = { components: Record<string, string[]> };

/** The foundation workspace's shared partials, from a component package's root. */
export function foundationPartialsDirectory(packageRoot: string): string {
  return resolve(packageRoot, '..', 'foundation', 'src', 'styles', 'components');
}

const FOUNDATION_PARTIAL_SPECIFIER = '@lostgradient/foundation/components/';
const TOKEN_READ = /var\(\s*(--cinder-[A-Za-z0-9_-]+)/g;
const PARTIAL_CLASS = /\bcinder-_([a-z][a-z0-9-]*)/g;
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/g;
const NOT_COMPONENT_SOURCE =
  /\.(?:test|type-test|test-support|fixture|example|examples|stories)\.[^/]+$/;
const SKIPPED_DIRECTORIES = new Set(['examples', 'node_modules']);

/** Every source file under `directory` a component draws with, skipping tests, examples and fixtures. */
function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name) && !entry.name.startsWith('.')) {
        files.push(...sourceFiles(path));
      }
    } else if (/\.(?:css|svelte|ts)$/.test(entry.name) && !NOT_COMPONENT_SOURCE.test(entry.name)) {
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

/** The stylesheets `css` imports that this module follows: relative ones and foundation's partials. */
function importsOf(css: string, file: string, partials: string): string[] {
  const imports: string[] = [];
  parse(css, { from: file }).walkAtRules('import', (rule) => {
    const specifier = /^\s*(?:url\()?\s*['"]([^'"]+)['"]/.exec(rule.params)?.[1];
    if (specifier === undefined) return;
    const target = specifier.startsWith(FOUNDATION_PARTIAL_SPECIFIER)
      ? join(partials, specifier.slice(FOUNDATION_PARTIAL_SPECIFIER.length))
      : specifier.startsWith('.')
        ? resolve(dirname(file), specifier)
        : undefined;
    if (target !== undefined && existsSync(target)) imports.push(target);
  });
  return imports;
}

/** The tokens read by a stylesheet and by everything it imports, each file once per `seen`. */
function readsOfStylesheet(
  file: string,
  text: string,
  partials: string,
  seen: Set<string>,
  into: Set<string>,
): void {
  if (seen.has(file)) return;
  seen.add(file);
  for (const token of readsOf(text, file)) into.add(token);
  for (const imported of importsOf(text, file, partials)) {
    readsOfStylesheet(imported, readFileSync(imported, 'utf8'), partials, seen, into);
  }
}

/** The tokens the stylesheets of the component in `directory` read, sorted. */
export function tokensReadBy(directory: string, partials: string): string[] {
  const reads = new Set<string>();
  const seen = new Set<string>();
  const partialsUsed = new Set<string>();
  for (const file of sourceFiles(directory)) {
    const text = readFileSync(file, 'utf8');
    if (file.endsWith('.css')) {
      readsOfStylesheet(file, text, partials, seen, reads);
      continue;
    }
    for (const match of text.matchAll(PARTIAL_CLASS)) partialsUsed.add(`_${match[1]}.css`);
    if (file.endsWith('.svelte')) {
      for (const block of text.matchAll(STYLE_BLOCK)) {
        readsOfStylesheet(`${file}#style${block.index}`, block[1]!, partials, seen, reads);
      }
    }
  }
  for (const partial of partialsUsed) {
    const path = join(partials, partial);
    if (existsSync(path))
      readsOfStylesheet(path, readFileSync(path, 'utf8'), partials, seen, reads);
  }
  return [...reads].toSorted();
}

/** The token readers of every component of the package at `packageRoot`, by component id. */
export async function buildTokenReaders(
  packageRoot: string,
  partials: string = foundationPartialsDirectory(packageRoot),
): Promise<TokenReaders> {
  const components: Record<string, string[]> = {};
  for (const { directory, name } of await discoverComponentDirectories(packageRoot)) {
    components[name] = tokensReadBy(directory, partials);
  }
  return { components };
}
