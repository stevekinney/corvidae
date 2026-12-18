/**
 * The shared machinery of the guards that turn a recurring owner rule into a failing check
 * (`documentation/repository/owner-rules.json` lists them).
 *
 * Each such guard scans source text, finds the sites that break its rule, and judges the count per
 * file against an allowlist of today's offenders: `{ "<path relative to the repository root>":
 * <count> }`. The allowlist only shrinks. A file with more sites than its entry (or any with no
 * entry) fails, a count above the same allowlist at the merge base of `HEAD` and `origin/main` fails
 * (the `main` the branch was built on, so a branch that has fallen behind is never refused for an
 * entry `main` removed since), and an entry that names
 * more sites than remain is reported so it can be lowered or removed. The fix for an offender is
 * product work and never part of the change that adds the guard.
 */

import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const repositoryRoot = join(import.meta.dir, '..');

/** Installed dependencies and generated output, mirroring `.gitignore`. Dot directories are skipped. */
const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'build',
  'dist',
  'artifacts',
  'coverage',
  'playwright-report',
  'test-results',
  'test-output',
]);

export type CountAllowlist = Record<string, number>;

/** Appends to `paths` every file under `directory` whose extension is in `extensions`. */
export function collectFiles(
  directory: string,
  extensions: ReadonlySet<string>,
  paths: string[],
  exclude?: RegExp,
): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      collectFiles(path, extensions, paths, exclude);
    } else if (
      entry.isFile() &&
      extensions.has(entry.name.slice(entry.name.lastIndexOf('.'))) &&
      !(exclude?.test(entry.name) ?? false)
    ) {
      paths.push(path);
    }
  }
}

export type Verdict = { problems: string[]; stale: string[] };

/**
 * Judges the sites found per file (a path relative to the repository root) against the allowlist.
 * Each site is a short description with its location. A file with more sites than its entry allows
 * is a problem; an entry that names more sites than the file holds is stale.
 */
export function judgeCounts(
  found: ReadonlyMap<string, readonly string[]>,
  allowlist: CountAllowlist,
): Verdict {
  const problems: string[] = [];
  const stale: string[] = [];
  for (const [file, sites] of found) {
    const allowed = Object.hasOwn(allowlist, file) ? allowlist[file]! : 0;
    if (sites.length <= allowed) continue;
    for (const site of sites.slice(allowed)) problems.push(`${file}:${site}`);
  }
  for (const [file, count] of Object.entries(allowlist)) {
    const held = found.get(file)?.length ?? 0;
    if (held < count) stale.push(`${file} - lists ${count} but holds ${held}`);
  }
  return { problems, stale };
}

/**
 * The commit every ratchet compares against: the merge base of `HEAD` and `origin/main`, which is the
 * `main` the branch was built on. A ratchet that compared with the tip of `origin/main` refused a
 * branch for an entry `main` removed after the branch forked, an entry the branch never touched. On
 * `main`, or when `HEAD` is an ancestor of `origin/main`, the merge base is `HEAD` itself. When there
 * is no merge base (a shallow clone that lacks the common history) the tip of `origin/main` stands in,
 * and `null` means there is no `origin/main` at all, so nothing is compared.
 */
export function ratchetBase(root: string = repositoryRoot): string | null {
  const merged = Bun.spawnSync(['git', 'merge-base', 'HEAD', 'origin/main'], { cwd: root });
  if (merged.exitCode === 0) return merged.stdout.toString().trim();
  const tip = Bun.spawnSync(['git', 'rev-parse', '--verify', '--quiet', 'origin/main^{commit}'], {
    cwd: root,
  });
  return tip.exitCode === 0 ? tip.stdout.toString().trim() : null;
}

/** How a ratchet's message names its baseline: the merge base, never the tip of `origin/main`. */
export const ratchetBaseName = 'the merge base with origin/main';

/** The entries of an allowlist that are higher than the same allowlist at the merge base. */
export function allowlistRaises(
  current: CountAllowlist,
  baseline: CountAllowlist | null,
): string[] {
  if (baseline === null) return [];
  return Object.entries(current)
    .filter(([file, count]) => count > (Object.hasOwn(baseline, file) ? baseline[file]! : 0))
    .map(
      ([file, count]) =>
        `${file} - the allowlist now allows ${count} where ${ratchetBaseName} allows ${Object.hasOwn(baseline, file) ? baseline[file] : 0}: an allowlist only shrinks`,
    );
}

/**
 * The files `git` sees renamed between the merge base and the working tree, from the old path to the
 * new one. An allowlist keyed by path must follow its file across a rename, or the move reads as a
 * new entry above the baseline's zero.
 */
export function renamesSinceBase(root: string = repositoryRoot): ReadonlyMap<string, string> {
  const renames = new Map<string, string>();
  const base = ratchetBase(root);
  if (base === null) return renames;
  const shown = Bun.spawnSync(['git', 'diff', '--name-status', '--find-renames', base], {
    cwd: root,
  });
  if (shown.exitCode !== 0) return renames;
  for (const line of shown.stdout.toString().split('\n')) {
    const [status, from, to] = line.split('\t');
    if (status?.startsWith('R') && from !== undefined && to !== undefined) renames.set(from, to);
  }
  return renames;
}

/** A baseline allowlist with each renamed file's entry moved to the file's new path. */
export function followRenames(
  baseline: CountAllowlist,
  renames: ReadonlyMap<string, string>,
): CountAllowlist {
  const followed: Record<string, number> = {};
  for (const [file, count] of Object.entries(baseline)) followed[renames.get(file) ?? file] = count;
  return followed;
}

/**
 * The allowlist at `path` at the merge base, following renames since, or `null` when the file is new
 * or there is no `origin/main`.
 */
export function baselineAllowlist(
  path: string,
  root: string = repositoryRoot,
): CountAllowlist | null {
  const base = ratchetBase(root);
  if (base === null) return null;
  const shown = Bun.spawnSync(['git', 'show', `${base}:${path}`], { cwd: root });
  if (shown.exitCode !== 0) return null;
  try {
    return followRenames(
      JSON.parse(shown.stdout.toString()) as CountAllowlist,
      renamesSinceBase(root),
    );
  } catch {
    return null;
  }
}

export type CountGuard = {
  /** The guard's name, which prefixes every line it prints. */
  name: string;
  /** What to do instead, printed above the failures. */
  advice: string;
  /** What the pass line says. */
  passed: string;
  /** Directories scanned, relative to the repository root. */
  directories: readonly string[];
  extensions: ReadonlySet<string>;
  /** A file name the scan skips (tests and harnesses). */
  exclude?: RegExp;
  /** The allowlist's path relative to the repository root. */
  allowlistPath: string;
  /** Replaces the directory walk: the files to scan, as paths relative to the repository root. */
  listFiles?: () => string[];
  /** The sites in one file, each as `<line> - <text>`. */
  find: (source: string, relativePath: string) => string[];
};

export function shorten(text: string, length = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > length ? `${flat.slice(0, length - 3)}...` : flat;
}

/**
 * The directories a guard scans, each relative to the repository root. An entry may hold `*`
 * segments (`components/examples/src/components/*\/examples`), which stand for every directory that
 * matches, so a guard can scan the examples beside every component without the rest of the package.
 */
export function expandScannedDirectories(
  directories: readonly string[],
  root: string = repositoryRoot,
): string[] {
  return directories.flatMap((directory) =>
    directory.includes('*')
      ? [...new Bun.Glob(directory).scanSync({ cwd: root, onlyFiles: false })]
          .filter((match) => statSync(join(root, match)).isDirectory())
          .toSorted()
      : [directory],
  );
}

/** Runs a count guard against the working tree and sets the exit code. */
export async function runCountGuard(guard: CountGuard): Promise<void> {
  const paths: string[] = [];
  if (guard.listFiles !== undefined) {
    for (const file of guard.listFiles()) paths.push(join(repositoryRoot, file));
  } else {
    for (const directory of expandScannedDirectories(guard.directories)) {
      collectFiles(join(repositoryRoot, directory), guard.extensions, paths, guard.exclude);
    }
  }
  const found = new Map<string, string[]>();
  for (const path of paths.toSorted()) {
    const file = relative(repositoryRoot, path);
    const sites = guard.find(await Bun.file(path).text(), file);
    if (sites.length > 0) found.set(file, sites);
  }
  const allowlist = (await Bun.file(
    join(repositoryRoot, guard.allowlistPath),
  ).json()) as CountAllowlist;
  const { problems, stale } = judgeCounts(found, allowlist);
  problems.push(...allowlistRaises(allowlist, baselineAllowlist(guard.allowlistPath)));

  for (const note of stale) {
    process.stdout.write(`${guard.name} - stale allowlist entry, lower or remove: ${note}\n`);
  }
  if (problems.length === 0) {
    process.stdout.write(`${guard.name} - OK (${guard.passed}).\n`);
    return;
  }
  process.stderr.write(`${guard.name} - ${guard.advice}\n\n`);
  for (const problem of problems) process.stderr.write(`  ${problem}\n`);
  process.exitCode = 1;
}

/** The 1-based line of `index` in `source`. */
export function lineOf(source: string, index: number): number {
  let line = 1;
  for (let position = source.indexOf('\n'); position !== -1 && position < index;) {
    line += 1;
    position = source.indexOf('\n', position + 1);
  }
  return line;
}
