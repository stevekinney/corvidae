import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The `components` directory that holds Cinder's core and its family workspaces. */
const COMPONENTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Cinder's `src` directories: core's, then each family workspace's (a `workspace:` dependency of
 * core beside it that holds components). Several foundation tests scan every component stylesheet
 * or source file that consumes a foundation rule. Cinder depends on this workspace, so the tests
 * read its files by path, never through a package dependency. A family's component keeps the
 * `src/components/<name>` path it had in core.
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

/** Each Cinder `src` directory's path below it that exists, for a test that scans all of them. */
export function cinderSourceDirectories(...segments: string[]): string[] {
  return cinderSourceRoots()
    .map((root) => join(root, ...segments))
    .filter((path) => existsSync(path));
}
