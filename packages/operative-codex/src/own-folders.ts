import { readdir, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * The folders a host keeps its own files in, such as its home and the folders it loads plugins and
 * skills from. Both answers follow links and compare files by identity, so neither another spelling
 * of a name nor another path to a folder changes one. Both reject when a folder cannot be read,
 * and nobody then knows.
 */
export interface OwnFolders {
  /** Whether the absolute `path` lands in one of them. The path may not exist yet. */
  holds(path: string): Promise<boolean>;
  /** Whether the absolute `directory` is one of them, contains one or lies inside one. */
  overlaps(directory: string): Promise<boolean>;
}

/** What is there on the way to a path, from the path up to the root of the disk. */
interface Place {
  /** The identity of each file or folder on the way, with the names that lead from it to the path. */
  readonly above: ReadonlyMap<string, readonly string[]>;
  /** The nearest one that exists, and the names below it that do not. */
  readonly nearest: { readonly identity: string; readonly missing: readonly string[] };
}

/** Whether nothing is there: a missing name, a link that loops, or a name below a file. */
function isMissing(error: unknown): boolean {
  const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : undefined;
  return code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR';
}

/**
 * A name as a disk that ignores case and composition compares it. The capitals of both cases, so
 * that `ß` and `ss`, and the two small forms of `Σ`, are one.
 */
function folded(name: string): string {
  return name.normalize('NFKC').toLowerCase().toUpperCase().normalize('NFKC');
}

async function identityOf(path: string): Promise<string> {
  const { dev, ino } = await stat(path, { bigint: true });
  return `${dev}:${ino}`;
}

/** How many links in a row are followed before they count as leading nowhere, as a disk does it. */
const MAXIMUM_LINKS = 40;

/** Where the link at `path` leads, or `undefined` when there is no link. */
async function targetOf(path: string): Promise<string | undefined> {
  let target: string;
  try {
    target = await readlink(path);
  } catch (error) {
    const notALink = error instanceof Error && Reflect.get(error, 'code') === 'EINVAL';
    if (notALink || isMissing(error)) return undefined;
    throw error;
  }
  // A `..` in it stays, because it is meant from the folder a link before it leads to.
  return isAbsolute(target) ? target : `${await realpath(dirname(path))}/${target}`;
}

/** The place of `path`. A link to something that does not exist leads to the place that will have. */
async function placeOf(path: string): Promise<Place> {
  let existing = path;
  let links = 0;
  const missing: string[] = [];
  for (;;) {
    try {
      existing = await realpath(existing);
      break;
    } catch (error) {
      const name = basename(existing);
      if (!isMissing(error) || existing === dirname(existing) || name === '..') throw error;
      const target = links < MAXIMUM_LINKS ? await targetOf(existing) : undefined;
      if (target !== undefined) {
        links += 1;
        existing = target;
        continue;
      }
      if (name !== '.') missing.unshift(folded(name));
      existing = dirname(existing);
    }
  }
  const nearest = { identity: await identityOf(existing), missing };
  const above = new Map([[nearest.identity, missing as readonly string[]]]);
  let below = missing;
  for (let at = existing; at !== dirname(at); at = dirname(at)) {
    below = [folded(basename(at)), ...below];
    above.set(await identityOf(dirname(at)), below);
  }
  return { above, nearest };
}

/** Whether `inner` is `outer` or lies below it. */
function isWithin(inner: Place, outer: Place): boolean {
  const below = inner.above.get(outer.nearest.identity);
  return (
    below !== undefined && outer.nearest.missing.every((name, position) => below[position] === name)
  );
}

/** `folder` and the links directly inside it, whether or not what they lead to exists. */
async function withLinked(folder: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [folder];
    throw error;
  }
  const links = entries.filter((entry) => entry.isSymbolicLink());
  return [folder, ...links.map((entry) => join(folder, entry.name))];
}

/**
 * The host's own folders, as `folders` lists them each time one of the questions is asked. What a
 * link directly inside one leads to counts as well, because a host loads a linked plugin or skill
 * as it does any other, and it counts before it exists.
 */
export function createOwnFolders(folders: () => Promise<readonly string[]>): OwnFolders {
  async function places(): Promise<Place[]> {
    const named = await folders();
    const listed = await Promise.all(named.map(withLinked));
    return Promise.all([...new Set(listed.flat())].map(placeOf));
  }
  return {
    async holds(path) {
      const [place, own] = await Promise.all([placeOf(path), places()]);
      return own.some((folder) => isWithin(place, folder));
    },
    async overlaps(directory) {
      // The disk follows a link before a `..` after it, and a program may drop the two together.
      const spellings = [...new Set([directory, resolve(directory)])];
      const [meant, own] = await Promise.all([Promise.all(spellings.map(placeOf)), places()]);
      return meant.some((place) =>
        own.some((folder) => isWithin(place, folder) || isWithin(folder, place)),
      );
    },
  };
}
