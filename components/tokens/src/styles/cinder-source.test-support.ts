import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Cinder's `src` directory. Several token tests read the component stylesheets that consume a
 * token. Cinder depends on this workspace, so the tests read its files by path, never through a
 * package dependency.
 */
const CINDER_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'core',
  'src',
);

/**
 * The foundation workspace's `src` directory, which holds the shared stylesheets that Cinder's
 * components compose. Foundation depends on this workspace, so tests read it by path too.
 */
const FOUNDATION_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'foundation',
  'src',
);

/** A path below the foundation workspace's `src` directory. */
export function foundationSource(...segments: string[]): string {
  return join(FOUNDATION_SOURCE, ...segments);
}

/** A path below Cinder's `src` directory. */
export function cinderSource(...segments: string[]): string {
  return join(CINDER_SOURCE, ...segments);
}
