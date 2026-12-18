import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The `components` directory that holds Cinder's core, its family workspaces and foundation. */
const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Cinder's `src` directories: core's, then each family workspace's (a `workspace:` dependency of
 * core beside it that holds components). Several token tests read the component stylesheets that
 * consume a token. Cinder depends on this workspace, so the tests read its files by path, never
 * through a package dependency. A family's component keeps the `src/components/<name>` path it
 * had in core.
 */
function cinderSourceRoots(): string[] {
  const manifest = JSON.parse(readFileSync(join(COMPONENTS, 'core', 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const families = Object.entries(manifest.dependencies ?? {})
    .filter(([name, range]) => range.startsWith('workspace:') && name.startsWith('@lostgradient/'))
    .map(([name]) => name.slice('@lostgradient/'.length))
    .filter((name) => name !== 'foundation' && name !== 'tokens')
    .map((name) => join(COMPONENTS, name, 'src'))
    .filter((source) => existsSync(join(source, 'components')))
    .toSorted();
  return [join(COMPONENTS, 'core', 'src'), ...families];
}

/**
 * The foundation workspace's `src` directory, which holds the shared stylesheets that Cinder's
 * components compose. Foundation depends on this workspace, so tests read it by path too.
 */
const FOUNDATION_SOURCE = join(COMPONENTS, 'foundation', 'src');

/** A path below the foundation workspace's `src` directory. */
export function foundationSource(...segments: string[]): string {
  return join(FOUNDATION_SOURCE, ...segments);
}

/**
 * A path below Cinder's `src` directory: core's when it holds the path (or none does), else the
 * family workspace's that does.
 */
export function cinderSource(...segments: string[]): string {
  const [core, ...families] = cinderSourceRoots();
  const inCore = join(core as string, ...segments);
  if (segments.length === 0 || existsSync(inCore)) return inCore;
  for (const family of families) {
    const path = join(family, ...segments);
    if (existsSync(path)) return path;
  }
  return inCore;
}
