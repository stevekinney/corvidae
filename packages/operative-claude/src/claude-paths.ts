/**
 * File confinement for the five file tools. A path is followed the way the file system follows it,
 * link by link, and the same path collapsed as text must reach the same place; anything that could
 * be read two ways is refused.
 *
 * This is a check in this package, not an OS sandbox: another process can still swap a link between
 * the check and the tool's use of the path.
 *
 * @module claude-paths
 */

import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

/** Characters a path, a pattern or a person's approval prompt must never carry. */
// oxlint-disable-next-line no-control-regex -- control characters are what this refuses
const controlCharacters = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Whether the text can be read one way only. A tool trims surrounding space and expands `~`, so
 * either would make the path checked here differ from the path used.
 */
function isPlain(text: string): boolean {
  return (
    text !== '' && text === text.trim() && !text.startsWith('~') && !controlCharacters.test(text)
  );
}

export function isWithin(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT';
}

/**
 * Where `value`, read from `base`, really is: every link resolved in order, `..` applied to the
 * resolved directory, and a missing tail appended as written. `undefined` when it cannot be known.
 */
function follow(base: string, value: string): string | undefined {
  let current = isAbsolute(value) ? sep : base;
  let missing = false;
  for (const segment of value.split(sep)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (missing) return undefined;
      current = dirname(current);
      continue;
    }
    const next = join(current, segment);
    if (missing) {
      current = next;
      continue;
    }
    try {
      current = lstatSync(next).isSymbolicLink() ? realpathSync.native(next) : next;
    } catch (error) {
      if (!isMissing(error)) return undefined;
      // A link that points nowhere is not missing: writing through it would create its target.
      missing = true;
      current = next;
    }
  }
  try {
    return missing ? current : realpathSync.native(current);
  } catch {
    return undefined;
  }
}

/** Whether `path` itself is a link, including one that points nowhere. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The real location of `value` inside `root`, or `undefined` when it is not provably inside. */
export function resolveWithin(root: string, value: string, base = root): string | undefined {
  if (!isPlain(value)) return undefined;
  const followed = follow(base, value);
  const collapsed = follow(base, resolve(base, value));
  if (followed === undefined || followed !== collapsed) return undefined;
  if (isLink(followed)) return undefined;
  return isWithin(root, followed) ? followed : undefined;
}

const magic = /[*?[{]/;

/** A brace group holding plain alternatives: no nesting, path, class or escape. */
const simpleGroup = /\{([^{}[\]/\\]*)\}/;
const mostExpansions = 64;

/** Every pattern the brace groups spell out, or `undefined` for braces that cannot be read. */
function expansions(pattern: string): readonly string[] | undefined {
  const found = simpleGroup.exec(pattern);
  if (found === null) return /[{}]/.test(pattern) ? undefined : [pattern];
  const results: string[] = [];
  for (const alternative of found[1]!.split(',')) {
    const next = expansions(
      `${pattern.slice(0, found.index)}${alternative}${pattern.slice(found.index + found[0].length)}`,
    );
    if (next === undefined || results.length + next.length > mostExpansions) return undefined;
    results.push(...next);
  }
  return results;
}

/**
 * Whether a glob pattern, searched from `base`, can only name files inside `root`. Anything that
 * could climb out (`..`, `~`, an escape, an extended group, a class holding a dot, or braces that
 * are not plain alternatives) is refused, and every spelling of the braces is judged.
 */
export function isConfinedPattern(root: string, base: string, pattern: string): boolean {
  if (/[@!+*?]\(/.test(pattern) || /\[[^\]]*\./.test(pattern)) return false;
  const spelled = expansions(pattern);
  return spelled !== undefined && spelled.every((each) => isConfinedSpelling(root, base, each));
}

function isConfinedSpelling(root: string, base: string, pattern: string): boolean {
  if (!isPlain(pattern)) return false;
  if (pattern.includes('..') || pattern.includes('\\')) return false;
  if (/(^|\/)~/.test(pattern)) return false;
  const segments = pattern.split(sep);
  const first = segments.findIndex((segment) => magic.test(segment));
  // The directory a search starts in: with no wildcard, a tool searches the parent for the name.
  const fixed = segments.slice(0, first === -1 ? -1 : first).join(sep);
  if (fixed === '') return !isAbsolute(pattern);
  return resolveWithin(root, fixed, base) !== undefined;
}
