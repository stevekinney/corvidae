import type { ApprovalContext } from '@lostgradient/codex-app-server';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * Names below an agent's folder that a change is always asked about, at any depth. Compared with
 * the source of Codex 0.174.0; a test fails when the pinned release changes, so that they are
 * compared again.
 */
const PROTECTED_NAMES: ReadonlySet<string> = new Set(['.git', '.codex', '.agents', '.aws']);

/** Whether `name` is a protected one, in any spelling a file system may take for the same name. */
function isProtected(name: string): boolean {
  const folded = name
    .normalize('NFKC')
    .replaceAll(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toLowerCase();
  return PROTECTED_NAMES.has(folded);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, 'code') === 'ENOENT';
}

/** The real path of `path`, or `undefined` when nothing is there. Throws when a link leads nowhere. */
async function realPathOf(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  try {
    await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  throw new Error('A link leads to a file that does not exist.');
}

/**
 * Whether the absolute `path` ends below `root`, a real path, with no protected name on the way.
 * It follows the path part by part, so the parts below the folder are known however the path spells
 * the folder itself. Throws when the path cannot be followed.
 */
async function endsInside(root: string, path: string): Promise<boolean> {
  let real = '/';
  let missing = false;
  let below: string[] | undefined = root === real ? [] : undefined;
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (missing) throw new Error('The path leaves a folder that does not exist.');
      real = dirname(real);
    } else {
      const next = join(real, part);
      const found: string | undefined = missing ? undefined : await realPathOf(next);
      missing = found === undefined;
      real = found ?? next;
    }
    if (below !== undefined) below.push(part);
    else if (real === root) below = [];
  }
  const prefix = root === '/' ? root : `${root}/`;
  if (!real.startsWith(prefix)) return false;
  return ![...(below ?? []), ...real.slice(prefix.length).split('/')].some(isProtected);
}

/**
 * Whether every file a change touches, both ends of a move included, is `inside` the agent's folder
 * and outside the protected names. The answer is `ask` for any other change, and whenever the files
 * are not all known or a path cannot be followed.
 */
export async function fileChangeScope(
  directory: string,
  change: ApprovalContext['fileChange'],
): Promise<'inside' | 'ask'> {
  if (
    change === undefined ||
    !change.complete ||
    change.changes.length === 0 ||
    change.changes.length !== change.fileCount ||
    !isAbsolute(directory)
  ) {
    return 'ask';
  }
  try {
    const root = await realpath(directory);
    for (const { path, movePath } of change.changes) {
      for (const end of movePath === undefined ? [path] : [path, movePath]) {
        // A replacement character stands for bytes the path lost on the way here.
        if (end === '' || end.includes('\u{fffd}')) return 'ask';
        const absolute = isAbsolute(end) ? end : `${directory}/${end}`;
        // Codex drops `..` with the part before it, and the file system follows a link first.
        for (const spelling of new Set([absolute, resolve(absolute)])) {
          if (!(await endsInside(root, spelling))) return 'ask';
        }
      }
    }
    return 'inside';
  } catch {
    return 'ask';
  }
}
