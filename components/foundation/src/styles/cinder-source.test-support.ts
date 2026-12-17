import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Cinder's `src` directory. Several foundation tests scan every component stylesheet or source
 * file that consumes a foundation rule. Cinder depends on this workspace, so the tests read its
 * files by path, never through a package dependency.
 */
const CINDER_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'core',
  'src',
);

/** A path below Cinder's `src` directory. */
export function cinderSource(...segments: string[]): string {
  return join(CINDER_SOURCE, ...segments);
}
