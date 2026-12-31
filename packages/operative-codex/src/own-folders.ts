import { readdir, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';

/**
 * The folders a host keeps its own files in, such as its home and the folders it loads plugins and
 * skills from. Both answers follow links and compare the folders the system opens by identity, so
 * neither another spelling of a name nor another path to a folder changes one. A link on the way to
 * one of the folders counts by its own place too, because whoever can replace it decides which
 * folder that is. Both reject when a folder cannot be read, and nobody then knows.
 */
export interface OwnFolders {
  /**
   * Whether the absolute `path` lands in one of them, or is a link on the way to one. The path may
   * not exist yet.
   */
  holds(path: string): Promise<boolean>;
  /**
   * Whether the absolute `directory` is one of them, contains one or lies inside one, or contains a
   * link on the way to one.
   */
  overlaps(directory: string): Promise<boolean>;
}

/** Where a path ends, from there up to the root of the disk. */
interface Place {
  /** The identity of each file or folder on the way, with the names that lead from it to the path. */
  readonly above: ReadonlyMap<string, readonly string[]>;
  /** The nearest one that exists, and the names below it that do not. */
  readonly nearest: { readonly identity: string; readonly missing: readonly string[] };
}

/** A path as the disk follows it. */
interface Route {
  readonly end: Place;
  /** The path itself, with a link at its end not followed. */
  readonly entry: Place;
  /** Each link it follows, and each folder it leaves with `..`, which a link could replace. */
  readonly turns: readonly Place[];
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

/** How many links in a row are followed before they count as leading nowhere, as a disk does it. */
const MAXIMUM_LINKS = 40;

/** Where macOS mounts the volume that holds `/Users`, `/private` and the rest a person can write. */
const DATA_VOLUME = '/System/Volumes/Data';

const SEPARATOR = sep === '/' ? /\/+/ : /[\\/]+/;

/** The names of `path` below the root of its disk. */
function namesOf(path: string): string[] {
  return path
    .slice(parse(path).root.length)
    .split(SEPARATOR)
    .filter((name) => name !== '' && name !== '.');
}

/** Follows paths, and reads each file or folder on the way once. One lasts for one question. */
function createDisk() {
  const identities = new Map<string, Promise<string>>();
  const targets = new Map<string, Promise<string | false | undefined>>();
  const opened = new Map<string, Promise<string | undefined>>();
  const onDataVolume = new Map<string, Promise<boolean>>();

  function once<Value>(
    known: Map<string, Promise<Value>>,
    path: string,
    read: () => Promise<Value>,
  ) {
    const found = known.get(path) ?? read();
    known.set(path, found);
    return found;
  }

  const identityOf = (path: string) =>
    once(identities, path, async () => {
      const { dev, ino } = await stat(path, { bigint: true });
      return `${dev}:${ino}`;
    });

  /** Where the link at `path` leads, `false` for anything else, or `undefined` for nothing. */
  const targetOf = (path: string) =>
    once(targets, path, async () => {
      try {
        return await readlink(path);
      } catch (error) {
        if (isMissing(error)) return undefined;
        if (error instanceof Error && Reflect.get(error, 'code') === 'EINVAL') return false;
        throw error;
      }
    });

  /** The path the system opens for `path`, or `undefined` when it opens nothing. */
  const openedAs = (path: string) =>
    once(opened, path, async () => {
      try {
        return await realpath(path);
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    });

  /** Whether macOS shows `path` below `/` though its data volume holds it, as it does `/Users`. */
  const isOnDataVolume = (path: string): Promise<boolean> =>
    once(onDataVolume, path, async () => {
      if (path === dirname(path)) return false;
      if (await isOnDataVolume(dirname(path))) return true;
      return (await openedAs(`${DATA_VOLUME}${path}`)) === path;
    });

  /**
   * The place of the names `missing` below `path`, which has no link in it. Its spelling can still
   * name another path, as macOS's `/dev/fd/<n>` does, so what the system opens for it counts.
   */
  async function placeOf(path: string, missing: readonly string[]): Promise<Place> {
    const existing = (await openedAs(path)) ?? path;
    const nearest = { identity: await identityOf(existing), missing };
    const above = new Map([[nearest.identity, missing]]);
    async function climb(from: string) {
      let below = missing;
      for (let at = from; at !== dirname(at); at = dirname(at)) {
        below = [folded(basename(at)), ...below];
        above.set(await identityOf(dirname(at)), below);
      }
    }
    await climb(existing);
    // The data volume has folders of its own around what macOS joins, such as another `/usr`.
    if (process.platform === 'darwin' && (await isOnDataVolume(existing))) {
      await climb(`${DATA_VOLUME}${existing}`);
    }
    return { above, nearest };
  }

  /** Follows `path`. A link to something that does not exist ends at the place that will have. */
  return async function follow(path: string): Promise<Route> {
    let at = parse(path).root;
    let names = namesOf(path);
    /** The names after `at` that nothing is there for, as they are spelled. */
    let missing: string[] = [];
    let links = 0;
    let entry: Place | undefined;
    const turns: Place[] = [];
    for (let name = names.shift(); name !== undefined; name = names.shift()) {
      if (name === '..') {
        if (missing.length > 0) throw new Error('The path leaves a folder that does not exist.');
        turns.push(await placeOf(at, []));
        at = dirname((await openedAs(at)) ?? at);
        continue;
      }
      const next = join(at, name);
      const target = missing.length > 0 ? undefined : await targetOf(next);
      if (target === false) {
        at = next;
        continue;
      }
      if (target === undefined || links === MAXIMUM_LINKS) {
        missing = [...missing, name];
        // The system opens some paths whose first names lead nowhere, as macOS does `/.vol/<n>/<n>`.
        const real = missing.length > 1 ? await openedAs(join(at, ...missing)) : undefined;
        if (real !== undefined) {
          at = real;
          missing = [];
        }
        continue;
      }
      links += 1;
      const link = await placeOf(at, [folded(name)]);
      turns.push(link);
      // The names of a target come before the rest, so the last one is the path's own at first.
      if (names.length === 0) entry ??= link;
      const { root } = parse(target);
      if (root !== '') at = root;
      names = [...namesOf(target), ...names];
    }
    const end = await placeOf(at, missing.map(folded));
    return { end, entry: entry ?? end, turns };
  };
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
  async function routes(follow: ReturnType<typeof createDisk>): Promise<Route[]> {
    const named = await folders();
    const listed = await Promise.all(named.map(withLinked));
    return Promise.all([...new Set(listed.flat())].map(follow));
  }
  return {
    async holds(path) {
      const follow = createDisk();
      const [{ end, entry }, own] = await Promise.all([follow(path), routes(follow)]);
      return own.some(
        (folder) =>
          isWithin(end, folder.end) ||
          // A link in one is a file of the host's, wherever it leads.
          isWithin(entry, folder.end) ||
          folder.turns.some((turn) => isWithin(turn, entry)),
      );
    },
    async overlaps(directory) {
      const follow = createDisk();
      // The disk follows a link before a `..` after it, and a program may drop the two together.
      const spellings = [...new Set([directory, resolve(directory)])];
      const [meant, own] = await Promise.all([Promise.all(spellings.map(follow)), routes(follow)]);
      return meant.some(({ end: place }) =>
        own.some(
          ({ end, turns }) =>
            isWithin(place, end) ||
            isWithin(end, place) ||
            turns.some((turn) => isWithin(turn, place)),
        ),
      );
    },
  };
}
