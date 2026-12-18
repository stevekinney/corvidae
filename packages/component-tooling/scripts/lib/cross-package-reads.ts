/**
 * Which files a source file reads by path.
 *
 * A test that reads another workspace's file by a relative path (`../../../../card/src/...`), or
 * through a helper that finds a component's file in whichever Cinder package holds it
 * (`cinderSource`, `cinderPath`), depends on that workspace without declaring it, so Turborepo's
 * graph does not know to run the test when the file changes. Cross-family tests live in the examples
 * workspace, which depends on every family through core. The move script's planner, its retrofit
 * stage and the guard test over every family read the same two functions.
 */

import { posix } from 'node:path';

const PATH_LITERAL = /(['"`])(\.{1,2}\/[^'"`\n]*)\1/g;
const STRING = String.raw`(?:'[^'\n]*'|"[^"\n]*"|\`[^\`\n]*\`)`;
/** Two or more string arguments in a row: the segments of a `join(...)` or `resolve(...)`. */
const SEGMENT_RUN = new RegExp(`${STRING}(?:\\s*,\\s*${STRING})+`, 'g');
const ANCHORED_LITERAL = /(['"`])(?:\$\{[^}]*\}\/)?(components\/[a-z0-9-]+(?:\/[^'"`\n]*)?)\1/g;
const HELPER_IMPORT =
  /\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"][^'"]*cinder-source\.test-support(?:\.ts)?['"]/g;
/** What precedes the literal of an import specifier: `from`, `import(` or a bare `import`. */
const IMPORT_SPECIFIER = /(?:\bfrom|\bimport\s*\(?)\s*$/;
/** The helper that only reads its text argument, never a file. */
const PURE_HELPER = 'componentStylesheetImportIndex';

/**
 * The repository paths a file's relative string literals name, normalised, from the directory of
 * `file` (a repository path). A literal that continues into a template expression, or into a glob,
 * names the directory before it.
 */
export function relativePathReads(
  text: string,
  file: string,
  { skipImports = false, anchored = false }: { skipImports?: boolean; anchored?: boolean } = {},
): string[] {
  // A comment reads nothing: a block comment that starts its line, and a line comment.
  const source = text.replaceAll(/^\s*\/\*[\s\S]*?\*\//gm, '').replaceAll(/^\s*\/\/.*$/gm, '');
  const directory = posix.dirname(file);
  const targets = new Set<string>();
  // Segmented paths: `join(dir, '..', '..', 'badge', 'src')` leaves the directory the same way a
  // `'../../badge/src'` literal does, and `join(root, 'components', 'tokens')` names a workspace.
  for (const run of source.matchAll(SEGMENT_RUN)) {
    const segments = [...(run[0] ?? '').matchAll(/(['"`])([^'"`\n]*)\1/g)].map(
      (segment) => segment[2] ?? '',
    );
    if (segments.some((segment) => segment.includes('$'))) continue;
    if (segments[0]?.startsWith('..') === true) {
      targets.add(posix.normalize(posix.join(directory, ...segments)).replace(/\/$/, ''));
    } else if (anchored && segments[0] === 'components') {
      targets.add(posix.normalize(segments.join('/')).replace(/\/$/, ''));
    }
  }
  if (anchored) {
    // A path anchored at the repository root: `'components/tokens/src/x.css'`, or one that
    // continues from a template expression (`${root}/components/tokens/...`).
    for (const match of source.matchAll(ANCHORED_LITERAL)) {
      targets.add((match[2] ?? '').split(/\$\{|\*/)[0]?.replace(/\/$/, '') ?? '');
    }
  }
  for (const match of source.matchAll(PATH_LITERAL)) {
    // The move script rewrites an import of a file it moves and declares the dependency itself, so
    // while a file is still in core only the paths it reads by other means are in question.
    if (
      skipImports &&
      IMPORT_SPECIFIER.test(source.slice(Math.max(0, match.index - 16), match.index))
    ) {
      continue;
    }
    const literal = (match[2] ?? '').split(/\$\{|\*/)[0] ?? '';
    // A literal that never leaves its own directory names a sibling, which no package boundary can cut.
    if (!literal.includes('../')) continue;
    targets.add(posix.normalize(posix.join(directory, literal)).replace(/\/$/, ''));
  }
  return [...targets].toSorted();
}

/**
 * Whether the file imports a helper that reads any Cinder package's files by name
 * (`cinderSource`, `cinderPath`, `cinderSourceDirectories`), as opposed to the one that only reads
 * its argument.
 */
export function readsThroughCinderSourceHelpers(source: string): boolean {
  for (const match of source.matchAll(HELPER_IMPORT)) {
    const names = (match[1] ?? '')
      .split(',')
      .map((name) =>
        name
          .trim()
          .replace(/^type\s+/, '')
          .replace(/\s+as\s+.*$/, ''),
      )
      .filter((name) => name !== '');
    if (names.some((name) => name !== PURE_HELPER)) return true;
  }
  return false;
}

/**
 * What a file reads that `isReadable` rejects: one entry per relative path it names that is not
 * readable, then a note when it reads through a Cinder source helper (which reaches every family).
 */
export function unreadableReads(
  source: string,
  file: string,
  isReadable: (path: string) => boolean,
  options: { skipImports?: boolean; anchored?: boolean; helpersReadable?: boolean } = {},
): string[] {
  const reads = relativePathReads(source, file, options).filter((path) => !isReadable(path));
  if (options.helpersReadable !== true && readsThroughCinderSourceHelpers(source)) {
    reads.push('cinder-source.test-support helpers');
  }
  return reads;
}

/** The workspace directory under `components/` a repository path is in, or undefined. */
export function componentsWorkspaceOf(path: string): string | undefined {
  return /^components\/([^/]+)(?:\/|$)/.exec(path)?.[1];
}
