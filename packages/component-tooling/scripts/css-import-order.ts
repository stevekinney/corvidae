/**
 * The order in which importing a module evaluates the stylesheets in its static import graph.
 *
 * ```sh
 * bun scripts/css-import-order.ts [entry.ts]   # one stylesheet per line, package-relative
 * ```
 *
 * A consumer that imports `@lostgradient/cinder` (Interborough, the playground's bundles) gets each
 * component's CSS through that component's barrel, which runs `import './<name>.css'`. A bundler
 * emits those stylesheets in module evaluation order, so the order of the root barrel's exports is
 * the order of the component rules inside `@layer cinder.components`. `css-fingerprint.ts` only
 * flattens `@import` chains, so it cannot see this order; this walk can.
 *
 * The walk follows static `import` and `export … from` statements (not `import type`/`export type`,
 * which compile away) depth first, in source order, through `.ts`, `.svelte.ts` and `.svelte`
 * modules (a `.svelte` file's `<script>` blocks), and records each stylesheet the first time it is
 * reached. Bare specifiers (packages) are not followed, except a Cinder family's
 * `<family>/components/…`, which the command line follows for the families of the package it runs
 * in and prints by the path the file had in core (`src/components/…`).
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import ts from 'typescript';

import { familyPackageRoots } from './lib/component-families.ts';

function moduleSource(file: string): string {
  const text = readFileSync(file, 'utf8');
  if (!file.endsWith('.svelte')) return text;
  return [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1] ?? '')
    .join('\n');
}

function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, moduleSource(file), ts.ScriptTarget.Latest, false);
  const specifiers: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly === true) continue;
      if (ts.isStringLiteral(statement.moduleSpecifier)) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier;
      if (specifier !== undefined && ts.isStringLiteral(specifier)) specifiers.push(specifier.text);
    }
  }
  return specifiers;
}

/**
 * The file a specifier names: a relative path, or `<package>/components/<path>` of a package in
 * `packages` (a name and its root), which every package of that kind maps to
 * `<root>/src/components/<path>`. Undefined for any other bare specifier.
 */
function specifierPath(
  specifier: string,
  from: string,
  packages: ReadonlyMap<string, string>,
): string | undefined {
  if (specifier.startsWith('.')) return resolve(dirname(from), specifier);
  const match = /^((?:@[^/]+\/)?[^/]+)\/components\/(.+)$/.exec(specifier);
  const root = match === null ? undefined : packages.get(match[1] ?? '');
  return root === undefined ? undefined : join(root, 'src', 'components', match?.[2] ?? '');
}

function resolveModule(
  specifier: string,
  from: string,
  packages: ReadonlyMap<string, string>,
): string | undefined {
  const base = specifierPath(specifier, from, packages);
  if (base === undefined) return undefined;
  return [base, `${base}.ts`, join(base, 'index.ts')].find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
  );
}

/**
 * The stylesheets evaluating `entry` reaches, in first-reached order, as absolute paths. The walk
 * also follows `<package>/components/…` specifiers of the packages in `packages` (a name and its
 * root), such as Cinder's family workspaces, whose components core's barrel re-exports.
 */
export function cssImportOrder(
  entry: string,
  packages: ReadonlyMap<string, string> = new Map(),
): string[] {
  const order: string[] = [];
  const seenStylesheets = new Set<string>();
  const visited = new Set<string>();
  const visit = (file: string): void => {
    if (visited.has(file)) return;
    visited.add(file);
    for (const specifier of runtimeSpecifiers(file)) {
      if (specifier.endsWith('.css')) {
        const stylesheet = specifierPath(specifier, file, packages);
        if (stylesheet !== undefined && !seenStylesheets.has(stylesheet)) {
          seenStylesheets.add(stylesheet);
          order.push(stylesheet);
        }
        continue;
      }
      if (/\.(?:json|svg|md|txt)$/.test(specifier)) continue;
      const target = resolveModule(specifier, file, packages);
      if (target !== undefined) visit(target);
    }
  };
  visit(resolve(entry));
  return order;
}

/** The Cinder family workspaces of the package at `packageRoot`, by name, for {@link cssImportOrder}. */
export function familyPackages(packageRoot: string): Map<string, string> {
  if (!existsSync(join(packageRoot, 'package.json'))) return new Map();
  return new Map(
    familyPackageRoots(packageRoot).map((root) => [
      (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string }).name,
      root,
    ]),
  );
}

/** A stylesheet's path below whichever of `roots` holds it: the path it had in core. */
export function packageRelativePath(stylesheet: string, roots: readonly string[]): string {
  const root = roots.find((candidate) => !relative(candidate, stylesheet).startsWith('..'));
  return relative(root ?? roots[0] ?? '', stylesheet);
}

if (import.meta.main) {
  // The package is the working directory, as for every tooling command run from a package.
  const packageRoot = process.cwd();
  const entry = resolve(packageRoot, process.argv[2] ?? join('src', 'index.ts'));
  const packages = familyPackages(packageRoot);
  for (const stylesheet of cssImportOrder(entry, packages)) {
    process.stdout.write(
      `${packageRelativePath(stylesheet, [packageRoot, ...packages.values()])}\n`,
    );
  }
}
