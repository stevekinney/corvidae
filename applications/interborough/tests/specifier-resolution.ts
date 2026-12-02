/**
 * Resolves an import specifier read out of source text the way the toolchain resolves it, for the
 * tests and guards that follow imports by reading text (the route table, the changing-controls
 * guard). A relative specifier resolves against the importing file; `~/` is the application root,
 * the alias in `tsconfig.json` and `tsconfig.browser.json` (`"~/*": ["./*"]`), so it resolves
 * against the directory that holds `package.json`.
 */
import { dirname, join, resolve } from 'node:path';

/** The `@lostgradient/interborough` package root, the directory `~/` names. */
export const APPLICATION_ROOT = resolve(import.meta.dir, '..');

/** The alias every cross-area import in the application is written with. */
export const APPLICATION_ALIAS = '~/';

/** Whether a specifier is one this module resolves: relative or application-aliased. */
export function isLocalSpecifier(specifier: string): boolean {
  return specifier.startsWith('.') || specifier.startsWith(APPLICATION_ALIAS);
}

/**
 * The absolute path a local specifier names from the importing file `importer` (an absolute path).
 * Throws for a specifier that is neither relative nor aliased, so a caller never reads a package
 * name as a path.
 */
export function resolveLocalSpecifier(importer: string, specifier: string): string {
  if (specifier.startsWith(APPLICATION_ALIAS)) {
    return join(APPLICATION_ROOT, specifier.slice(APPLICATION_ALIAS.length));
  }
  if (specifier.startsWith('.')) return resolve(dirname(importer), specifier);
  throw new Error(`${specifier} is neither relative nor ${APPLICATION_ALIAS}-aliased.`);
}
