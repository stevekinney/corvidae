/**
 * One component package the component generators run on: cinder, chat, editor or terminal.
 *
 * The generators default to cinder; `--package-root <dir>` on `generate-component-artifacts.ts`
 * runs them on another package, whose name comes from its `package.json` and whose components live
 * in `src/lib/components/`.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { familyPackageRoots } from './component-families.ts';
import { componentsRootOf } from './component-meta.ts';

/** Cinder's package root, the default for every generator stage. */
export const CINDER_PACKAGE_ROOT = join(import.meta.dir, '../../../../components/core');

export type ComponentPackage = {
  /** Absolute package root. */
  root: string;
  /** The package name. */
  name: string;
  /**
   * The import specifier its components ship under: the package name, or Cinder's for a Cinder
   * family (`familyPackageRoots`), whose components are imported from `@lostgradient/cinder`.
   */
  publicImport: string;
  /** Absolute directory holding the component directories. */
  componentsRoot: string;
  /** Cinder alone has a root barrel, a CSS aggregator, constraints and an a2ui catalog. */
  isCinder: boolean;
};

export function componentPackage(root: string = CINDER_PACKAGE_ROOT): ComponentPackage {
  const absolute = resolve(root);
  const manifest: unknown = JSON.parse(readFileSync(join(absolute, 'package.json'), 'utf8'));
  const name =
    typeof manifest === 'object' && manifest !== null && 'name' in manifest
      ? String(manifest.name)
      : '';
  if (!name.startsWith('@lostgradient/')) {
    throw new Error(`${absolute}/package.json does not name a @lostgradient package`);
  }
  const isCinder = absolute === resolve(CINDER_PACKAGE_ROOT);
  return {
    root: absolute,
    name,
    publicImport: !isCinder && isCinderFamily(absolute) ? cinderName() : name,
    componentsRoot: componentsRootOf(absolute),
    isCinder,
  };
}

function cinderName(): string {
  return (
    JSON.parse(readFileSync(join(CINDER_PACKAGE_ROOT, 'package.json'), 'utf8')) as { name: string }
  ).name;
}

function isCinderFamily(root: string): boolean {
  if (!existsSync(join(CINDER_PACKAGE_ROOT, 'package.json'))) return false;
  const candidate = realpathSync(root);
  return familyPackageRoots(CINDER_PACKAGE_ROOT, candidate).includes(candidate);
}

/** A path inside the package, relative to its root, with forward slashes. */
export function packageRelative(pkg: ComponentPackage, path: string): string {
  return relative(pkg.root, path).split('\\').join('/');
}
