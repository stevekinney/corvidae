import { dirname, join, relative, sep } from 'node:path';

export const PLAYGROUND_ROOT = dirname(import.meta.dirname);
/** The application sits two directories below the repository root, at `applications/playground`. */
export const REPOSITORY_ROOT = dirname(dirname(PLAYGROUND_ROOT));
export const PLAYGROUND_TEMP_ROOT = join(PLAYGROUND_ROOT, '.tmp');
export const EXAMPLE_UPDATE_DIRECTORY = join(
  PLAYGROUND_TEMP_ROOT,
  'live-examples',
  String(process.pid),
);
/** The root component every imperatively mounted example, preview, and fixture renders beneath. */
export const CODE_HIGHLIGHTER_ROOT_PATH = join(
  PLAYGROUND_ROOT,
  'src',
  'code-highlighter-root.svelte',
);

export function relativeImportSpecifier(fromDirectory: string, targetPath: string): string {
  const relativePath = relative(fromDirectory, targetPath).replaceAll(sep, '/');
  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`;
}

/**
 * `path` relative to the repository root, with POSIX separators. Anything the static export
 * publishes names source files this way, so the exported bytes are the same in every checkout
 * and never reveal the build machine's directory layout.
 */
export function repositoryRelativePath(path: string): string {
  return relative(REPOSITORY_ROOT, path).replaceAll(sep, '/');
}
