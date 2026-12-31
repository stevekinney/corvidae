import type { ApprovalContext } from '@lostgradient/codex-app-server';
import { lstat, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import type { OwnFolders } from './own-folders.ts';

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

/** The real path of `path`, or `undefined` when nothing is there. Throws when a link leads nowhere. */
async function realPathOf(path: string): Promise<string | undefined> {
  try {
    await lstat(path);
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, 'code') === 'ENOENT') return undefined;
    throw error;
  }
  return realpath(path);
}

/**
 * What is known about where a change lands: `free` when every file is inside the agent's folder and
 * the change needs no question for that, `inside` when every file is inside it and one of them is
 * asked about, `own` when one of those is in a folder of the host's own, `unknown` for any other
 * change.
 */
export type FileChangeScope = 'free' | 'inside' | 'own' | 'unknown';

/**
 * Where the absolute `path` ends, seen from `root`, a real path. It follows the path part by part,
 * so the parts below the folder are known however the path spells the folder itself. Throws when the
 * path cannot be followed, or `isOwn` cannot tell whether it lands in a folder of the host's own.
 */
async function scopeOfPath(
  root: string,
  path: string,
  isOwn: (path: string) => Promise<boolean>,
): Promise<FileChangeScope> {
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
  if (!real.startsWith(prefix)) return 'unknown';
  if (await isOwn(real)) return 'own';
  if ([...(below ?? []), ...real.slice(prefix.length).split('/')].some(isProtected)) {
    return 'inside';
  }
  if (missing) return 'free';
  // The content of a file with a second hard link is also a file somewhere else.
  const { nlink } = await stat(real);
  return nlink === 1 ? 'free' : 'inside';
}

/**
 * The scope of a whole change, both ends of a move included. It is `unknown` whenever the files are
 * not all known or a path cannot be followed. A file that lands in one of `ownFolders`, the host's
 * own, is asked about as one in `.git` is.
 */
export async function fileChangeScope(
  directory: string,
  change: ApprovalContext['fileChange'],
  ownFolders?: Pick<OwnFolders, 'holds'>,
): Promise<FileChangeScope> {
  const isOwn = async (path: string) => (await ownFolders?.holds(path)) === true;
  if (
    change === undefined ||
    !change.complete ||
    change.changes.length === 0 ||
    change.changes.length !== change.fileCount ||
    !isAbsolute(directory)
  ) {
    return 'unknown';
  }
  let scope: FileChangeScope = 'free';
  try {
    const root = await realpath(directory);
    for (const { path, movePath } of change.changes) {
      for (const end of movePath === undefined ? [path] : [path, movePath]) {
        // A replacement character stands for bytes the path lost on the way here.
        if (end.includes('\u{fffd}')) return 'unknown';
        const absolute = isAbsolute(end) ? end : `${directory}/${end}`;
        // Codex drops `..` with the part before it, and the file system follows a link first.
        for (const spelling of new Set([absolute, resolve(absolute)])) {
          const found = await scopeOfPath(root, spelling, isOwn);
          if (found === 'unknown') return found;
          if (found === 'own' || (found === 'inside' && scope === 'free')) scope = found;
        }
      }
    }
  } catch {
    return 'unknown';
  }
  return scope;
}
