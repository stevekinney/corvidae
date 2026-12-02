import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import ts from 'typescript';

/**
 * COR-2730: a workspace whose `tsconfig.json` maps `paths` `"~/*"` (Interborough) writes `~/x`
 * for a file of its own tree. That specifier names no package, so a reader that splits it on `/`
 * sees a package called `~`. A guard that classifies specifiers resolves it through this mapping
 * first and applies its package rules only to what is left.
 */

/** The `~/*` target patterns a workspace's `tsconfig.json` declares, or `[]` when it has none. */
export function readAliasTargets(root: string, workspaceDirectory: string): readonly string[] {
  let text: string;
  try {
    text = readFileSync(posix.join(root, workspaceDirectory, 'tsconfig.json'), 'utf8');
  } catch {
    return [];
  }
  const { config } = ts.parseConfigFileTextToJson('tsconfig.json', text);
  const targets: unknown = config?.compilerOptions?.paths?.['~/*'];
  return Array.isArray(targets)
    ? targets.filter((target): target is string => typeof target === 'string')
    : [];
}

/**
 * The repository-relative path a `~/` specifier names in `workspaceDirectory`, or `undefined`
 * for any other specifier or a workspace that maps no `~/*`. A `~/` specifier without a mapping
 * stays a package named `~`, which the caller then refuses as undeclared.
 */
export function resolveAliasImport(
  specifier: string,
  workspaceDirectory: string,
  aliasTargets: readonly string[],
): string | undefined {
  const target = aliasTargets[0];
  if (!specifier.startsWith('~/') || target === undefined) return undefined;
  const resolved = target.replace('*', specifier.slice(2));
  return posix.normalize(posix.join(workspaceDirectory, resolved));
}

/** Whether `path` (repository-relative) lies inside `directory`. */
export function isInsideDirectory(path: string, directory: string): boolean {
  return path === directory || path.startsWith(`${directory}/`);
}
