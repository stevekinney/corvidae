import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative as relativePath } from 'node:path';

/**
 * Resolve `requestedPath` against `baseDir`, rejecting anything that would
 * lexically escape it: any `.` or `..` path *segment* (not merely a `..`
 * substring, which would also reject harmless filenames like `foo..css`), a
 * leading or embedded empty segment (e.g. a leading `/` or a doubled `//`),
 * or — as defense-in-depth — a `join()`-then-`relative()` round-trip that
 * lands outside `baseDir`. Segments are split on both `/` and `\`: `join()`
 * is platform-specific (win32 treats `\` as a separator; POSIX doesn't), so
 * splitting on `/` alone would let a backslash-disguised `..` segment (e.g.
 * `foo/..\..\secret.css`) slip past this check on POSIX while still
 * escaping `baseDir` if the same code ran on win32. Returns the absolute
 * path, or `null` when the request is unsafe.
 *
 * This is a LEXICAL containment check only — it operates on path strings and
 * does not call `fs.realpath`/`fs.lstat`. It does not detect a symlink
 * located inside `baseDir` whose target resolves outside `baseDir`; such a
 * symlink would pass this check and the subsequent `Bun.file().exists()`
 * read would follow it. The roots the playground serves point directly at
 * `components/<name>/src/...`, not through `node_modules`, and hold no symlinks. A file reached
 * through a package specifier does go through `node_modules`, so a caller serving one checks it
 * with `isInsideRoots` as well.
 */
export function resolveSafePath(baseDir: string, requestedPath: string): string | null {
  // A NUL byte survives every string-level check here but makes Bun.file()
  // throw a TypeError at the call site, surfacing as an unhandled rejection
  // instead of a clean 404 — reject it at the boundary that owns the contract.
  if (requestedPath.includes('\0')) return null;

  const segments = requestedPath.split(/[/\\]/);
  const hasUnsafeSegment = segments.some(
    (segment) => segment === '' || segment === '.' || segment === '..',
  );
  if (hasUnsafeSegment) return null;

  const resolved = join(baseDir, requestedPath);
  const relativeToBase = relativePath(baseDir, resolved);
  if (relativeToBase.startsWith('..') || isAbsolute(relativeToBase)) return null;
  return resolved;
}

/**
 * The source directories of the workspaces the playground serves stylesheets from: Cinder's own
 * `src` and the `src` of every `components/*` workspace Cinder depends on (the tokens workspace
 * today, and foundation and each family once they are extracted). They are read from Cinder's
 * `package.json` dependencies, so a workspace Cinder gains is served without a list kept here.
 * Each root is a real path, so a file reached through a `node_modules` symlink compares equal.
 */
export function allowedSourceRoots(corePackageRoot: string): string[] {
  const manifest = JSON.parse(readFileSync(join(corePackageRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  const roots = [join(corePackageRoot, 'src')];
  const componentsDirectory = dirname(realpathSync(corePackageRoot));
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!range.startsWith('workspace:')) continue;
    const entry = realpathSync(Bun.resolveSync(name, corePackageRoot));
    const packageRoot = dirname(dirname(entry));
    if (dirname(packageRoot) === componentsDirectory) roots.push(join(packageRoot, 'src'));
  }
  return roots.map((root) => realpathSync(root));
}

/**
 * Whether `file` is, once its symlinks are followed, inside one of `roots`. The lexical check in
 * `resolveSafePath` cannot see a symlink, and a package specifier resolves through `node_modules`.
 * A file that does not exist is outside every root.
 */
export function isInsideRoots(roots: readonly string[], file: string): boolean {
  let real: string;
  try {
    real = realpathSync(file);
  } catch {
    return false;
  }
  return roots.some((root) => {
    const inside = relativePath(root, real);
    return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside);
  });
}
