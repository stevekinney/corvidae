/** Which paths are in a folder of the host's own, with real folders and links. */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createOwnFolders } from './own-folders.ts';

let root = '';
let home = '';
/** Whether this disk takes two spellings of a name for one. */
let foldsNames = false;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'own-folders-')));
  home = join(root, 'Home');
  await mkdir(join(home, 'agents'), { recursive: true });
  await mkdir(join(root, 'project', 'notes'), { recursive: true });
  await mkdir(join(root, 'linked-plugin'));
  await mkdir(join(root, 'Home-beside'));
  await writeFile(join(root, 'linked-file.md'), 'linked');
  await symlink(home, join(root, 'home-link'));
  await symlink(join(root, 'linked-plugin'), join(home, 'plugin-link'));
  await symlink(join(root, 'linked-file.md'), join(home, 'file-link.md'));
  await symlink(join(home, 'nowhere'), join(home, 'broken-link'));
  foldsNames = await stat(join(root, 'hOME')).then(
    () => true,
    () => false,
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const own = (...folders: string[]) => createOwnFolders(async () => folders);

describe('holds', () => {
  const cases: [name: string, path: () => string, held: boolean][] = [
    ['the folder itself', () => home, true],
    ['a file in it', () => join(home, 'agents', 'one.md'), true],
    ['a file in folders that do not exist', () => join(home, 'a', 'b', 'new.md'), true],
    ['a path through a link to it', () => join(root, 'home-link', 'agents', 'one.md'), true],
    ['a folder it links to', () => join(root, 'linked-plugin', 'plugin.ts'), true],
    ['a file it links to', () => join(root, 'linked-file.md'), true],
    ['a folder beside it', () => join(root, 'project', 'notes', 'new.md'), false],
    ['a name that only starts like it', () => join(root, 'Home-beside', 'new.md'), false],
    ['a file beside it that does not exist', () => join(root, 'new.md'), false],
  ];
  test.each(cases)('%s', async (_name, path, held) => {
    expect(await own(home).holds(path())).toBe(held);
  });

  test('a path in another spelling, where the disk takes it for the same name', async () => {
    expect(await own(home).holds(join(root, 'hOME', 'AGENTS', 'new.md'))).toBe(foldsNames);
  });

  test('a folder that does not exist yet, in any spelling', async () => {
    const later = own(join(root, 'project', 'Later', 'skills'));
    expect(await later.holds(join(root, 'project', 'Later', 'skills', 'one', 'SKILL.md'))).toBe(
      true,
    );
    expect(await later.holds(join(root, 'project', 'later', 'SKILLS', 'one.md'))).toBe(true);
    expect(await later.holds(join(root, 'project', 'Later', 'other.md'))).toBe(false);
  });

  test('a folder that leads somewhere else since', async () => {
    const link = join(root, 'moving-link');
    const target = join(root, 'moved-to');
    await mkdir(target);
    await symlink(join(root, 'project'), link);
    const folders = own(link);
    expect(await folders.holds(join(target, 'new.md'))).toBe(false);
    await rm(link);
    await symlink(target, link);
    expect(await folders.holds(join(target, 'new.md'))).toBe(true);
  });

  test('a folder that moved and left a link behind', async () => {
    const before = join(root, 'before');
    await mkdir(before);
    const folders = own(before);
    const after = join(root, 'project', 'after');
    await rename(before, after);
    await symlink(after, before);
    expect(await folders.holds(join(after, 'new.md'))).toBe(true);
  });

  describe('what a link leads to that does not exist yet', () => {
    /** A project whose folder `dist` is missing, and a folder of the host's own with `links` in it. */
    async function linkedTo(name: string, target: (project: string) => string) {
      const project = join(root, `project-${name}`);
      const plugins = join(root, `plugins-${name}`);
      await mkdir(project);
      await mkdir(plugins);
      const link = join(plugins, 'mine');
      await symlink(target(project), link);
      return { project, plugins, link };
    }
    const targets: [name: string, target: (project: string) => string][] = [
      ['absolute', (project) => join(project, 'dist')],
      ['relative', () => '../project-relative/dist'],
      ['trailing', (project) => `${join(project, 'dist')}/`],
      ['deeper', (project) => join(project, 'dist', 'plugins', 'one')],
    ];
    test.each(targets)('%s', async (name, target) => {
      const { project, plugins, link } = await linkedTo(name, target);
      const below = name === 'deeper' ? ['dist', 'plugins', 'one'] : ['dist'];
      for (const folders of [own(plugins), own(link)]) {
        expect(await folders.holds(join(project, ...below, 'plugin.ts'))).toBe(true);
        expect(await folders.holds(join(project, 'notes.md'))).toBe(false);
        expect(await folders.overlaps(project)).toBe(true);
        expect(await folders.overlaps(join(root, 'project'))).toBe(false);
      }
      // It is still one of them once the folder is there.
      await mkdir(join(project, ...below), { recursive: true });
      expect(await own(plugins).holds(join(project, ...below, 'plugin.ts'))).toBe(true);
    });

    test('through a second link', async () => {
      const { project, plugins } = await linkedTo('twice', (folder) => join(folder, 'current'));
      await symlink('dist', join(project, 'current'));
      expect(await own(plugins).holds(join(project, 'dist', 'plugin.ts'))).toBe(true);
      expect(await own(plugins).holds(join(project, 'notes.md'))).toBe(false);
    });
  });

  test('a link that leads back to itself holds nothing but its own place', async () => {
    const loops = join(root, 'loops');
    await mkdir(loops);
    await symlink(join(loops, 'second'), join(loops, 'first'));
    await symlink(join(loops, 'first'), join(loops, 'second'));
    for (const folders of [own(loops), own(join(loops, 'first'))]) {
      expect(await folders.holds(join(loops, 'first', 'new.md'))).toBe(true);
      expect(await folders.holds(join(root, 'project', 'new.md'))).toBe(false);
    }
  });

  test('a folder that does not exist yet, in the spellings a disk takes for one name', async () => {
    const project = join(root, 'project');
    for (const [listed, ...spellings] of [
      ['Stra\u{df}e', 'STRASSE', 'strasse', 'STRA\u{1e9e}E'],
      [
        '\u{39f}\u{394}\u{39f}\u{3a3}',
        '\u{3bf}\u{3b4}\u{3bf}\u{3c2}',
        '\u{3bf}\u{3b4}\u{3bf}\u{3c3}',
      ],
      ['Caf\u{e9}', 'CAFE\u{301}'],
    ] as const) {
      for (const spelling of spellings) {
        expect(await own(join(project, listed)).holds(join(project, spelling, 'new.md'))).toBe(
          true,
        );
        expect(await own(join(project, spelling)).holds(join(project, listed, 'new.md'))).toBe(
          true,
        );
      }
    }
    expect(await own(join(project, 'Strase')).holds(join(project, 'STRASSE', 'a.md'))).toBe(false);
  });

  test('rejects when the folders cannot be read', async () => {
    const unknown = createOwnFolders(async () => {
      throw new Error('The list cannot be read.');
    });
    const unread = { message: 'The list cannot be read.' };
    expect(await rejectionOf(unknown.holds(join(root, 'new.md')))).toMatchObject(unread);
    expect(await rejectionOf(unknown.overlaps(root))).toMatchObject(unread);
  });
});

test('a link deeper in one is held, and what it leads to is not', async () => {
  const deep = join(home, 'deep', 'inner');
  await mkdir(deep, { recursive: true });
  const project = join(root, 'project');
  await writeFile(join(project, 'index.ts'), '');
  // The link in the folder leads to a second one, so the place of the first has to count.
  await symlink('index.ts', join(project, 'hop.ts'));
  await symlink(join(project, 'hop.ts'), join(deep, 'index.ts'));
  expect(await own(home).holds(join(deep, 'index.ts'))).toBe(true);
  expect(await own(home).holds(join(project, 'hop.ts'))).toBe(false);
  expect(await own(home).holds(join(project, 'index.ts'))).toBe(false);
});

test('a folder named by an open file is the folder that file is', async () => {
  const open = await openFile(join(home, 'agents'));
  try {
    expect(await own(home).overlaps(`/dev/fd/${open.fd}`)).toBe(true);
    expect(await own(join(root, 'project')).overlaps(`/dev/fd/${open.fd}`)).toBe(false);
  } finally {
    await open.close();
  }
});

// Another system opens none of these spellings, so there is nothing to compare there.
describe.skipIf(process.platform !== 'darwin')('a folder in a spelling only macOS opens', () => {
  const spellings: [name: string, spell: (path: string) => Promise<string>][] = [
    [
      'by its number',
      async (path) => {
        const { dev, ino } = await stat(path, { bigint: true });
        return `/.vol/${dev}/${ino}`;
      },
    ],
    ['on the data volume', async (path) => `/System/Volumes/Data${path}`],
  ];
  test.each(spellings)('%s', async (_name, spell) => {
    const beside = await spell(join(root, 'project'));
    for (const folder of [home, join(home, 'agents'), join(root, 'linked-plugin')]) {
      const spelled = await spell(folder);
      expect(await own(home).overlaps(spelled)).toBe(true);
      expect(await own(home).holds(`${spelled}/later/new.md`)).toBe(true);
      expect(await own(spelled).overlaps(folder)).toBe(true);
      expect(await own(spelled).holds(join(folder, 'new.md'))).toBe(true);
      expect(await own(spelled).overlaps(beside)).toBe(false);
    }
    expect(await own(home).overlaps(await spell(root))).toBe(true);
    expect(await own(home).overlaps(beside)).toBe(false);
    expect(await own(home).holds(`${beside}/new.md`)).toBe(false);
  });

  test('around one, as the whole data volume', async () => {
    for (const around of ['/System/Volumes/Data', '/System/Volumes']) {
      expect(await own(home).overlaps(around)).toBe(true);
    }
    expect(await own(home).overlaps('/System/Library')).toBe(false);
  });

  // macOS lists each folder it joins from the data volume, with its path on both. Nothing is written.
  test('below a folder that macOS joins, from every folder above it on both volumes', async () => {
    const above = (path: string): string[] =>
      path === dirname(path) ? [path] : [path, ...above(dirname(path))];
    const unseen: string[] = [];
    let deeper = 0;
    const list = await readFile('/usr/share/firmlinks', 'utf8');
    for (const line of list.trim().split('\n')) {
      const [joined = '', onVolume = ''] = line.split('\t');
      const spelled = [joined, join('/System/Volumes/Data', onVolume)];
      if (!existsSync(joined)) continue;
      if (dirname(joined) !== '/') deeper += 1;
      // Left with `..`, it leads to the folder that `/` shows around it, in both spellings.
      const besideJoined = own(join(dirname(joined), 'of-the-host'));
      for (const path of spelled) {
        if (!(await besideJoined.overlaps(`${path}/..`))) unseen.push(`beside ${path}`);
      }
      for (const folder of spelled.flatMap((path) => [`${path}/of-the-host`, `${path}/..`])) {
        for (const around of new Set(spelled.flatMap(above))) {
          if (!(await own(folder).overlaps(around))) unseen.push(`${folder} from ${around}`);
        }
      }
    }
    expect(unseen).toEqual([]);
    expect(deeper).toBeGreaterThan(0);
  });
});

describe('overlaps', () => {
  const cases: [name: string, directory: () => string, overlaps: boolean][] = [
    ['the folder itself', () => home, true],
    ['a folder in it', () => join(home, 'agents'), true],
    ['a folder around it', () => root, true],
    ['a link to it', () => join(root, 'home-link'), true],
    ['a folder it links to', () => join(root, 'linked-plugin'), true],
    ['a folder beside it', () => join(root, 'project'), false],
    ['a name that only starts like it', () => join(root, 'Home-beside'), false],
  ];
  test.each(cases)('%s', async (_name, directory, overlaps) => {
    expect(await own(home).overlaps(directory())).toBe(overlaps);
  });

  describe('a folder with a link on the way to one', () => {
    /** Folders by name under a root of their own, with a folder of the host's own named `own`. */
    async function layout(name: string, folders: readonly string[]) {
      const base = join(root, `way-${name}`);
      for (const folder of ['own', 'store', 'beside', ...folders]) {
        await mkdir(join(base, folder), { recursive: true });
      }
      const at = (path: string) => join(base, path);
      return { at, link: (from: string, to: string) => symlink(to, at(from)) };
    }

    test.each([
      ['absolute', (at: (path: string) => string) => at('store')],
      ['relative', () => '../store'],
      ['missing', () => '../store/later'],
    ])('that an own link passes through, %s', async (name, target) => {
      const { at, link } = await layout(name, ['project/deep']);
      await link('own/mine', at('project/current'));
      await link('project/current', target(at));
      const folders = own(at('own'));
      expect(await folders.overlaps(at('project'))).toBe(true);
      expect(await folders.overlaps(at('store'))).toBe(true);
      expect(await folders.overlaps(at('project/deep'))).toBe(false);
      expect(await folders.overlaps(at('beside'))).toBe(false);
      // The link itself is held, and the files beside it are not.
      expect(await folders.holds(at('project/current'))).toBe(true);
      expect(await folders.holds(at('project/notes.md'))).toBe(false);
    });

    test('that a listed folder is, or lies behind', async () => {
      const { at, link } = await layout('listed', ['person/project', 'store/agents']);
      await link('person/.home', at('store'));
      for (const listed of ['person/.home', 'person/.home/agents']) {
        expect(await own(at(listed)).overlaps(at('person'))).toBe(true);
        expect(await own(at(listed)).overlaps(at('person/project'))).toBe(false);
      }
      // A change can replace the link, though it leads to a folder around the listed one.
      expect(await own(at('person/.home/agents')).holds(at('person/.home'))).toBe(true);
    });

    test('at each step of a chain of three', async () => {
      const { at, link } = await layout('chain', ['first', 'second', 'third']);
      await link('own/mine', '../first/link');
      await link('first/link', '../second/link');
      await link('second/link', at('third/link'));
      await link('third/link', '../store');
      const folders = own(at('own'));
      for (const step of ['first', 'second', 'third', 'store']) {
        expect(await folders.overlaps(at(step))).toBe(true);
      }
      expect(await folders.overlaps(at('beside'))).toBe(false);
    });

    test('that stands before the end of a target', async () => {
      const { at, link } = await layout('middle', ['project', 'store/inner']);
      await link('own/mine', at('project/current/inner'));
      await link('project/current', '../store');
      expect(await own(at('own')).overlaps(at('project'))).toBe(true);
      await link('beside/to-project', '../project');
      for (const spelling of ['project/current', 'beside/to-project/current']) {
        expect(await own(at('own')).holds(at(spelling))).toBe(true);
      }
      expect(await own(at('own')).holds(at('store/other.md'))).toBe(false);
    });

    test('or behind a missing folder that a target leaves, so nobody can tell', async () => {
      const { at, link } = await layout('leaves-nothing', ['project']);
      await link('own/mine', '../project/nothing/../dist');
      expect(await rejectionOf(own(at('own')).overlaps(at('beside')))).toBeInstanceOf(Error);
      const path = `${at('beside')}/nothing/../notes.md`;
      expect(await rejectionOf(own(at('store')).holds(path))).toBeInstanceOf(Error);
    });

    test('that cannot be followed, so nobody can tell', async () => {
      const { at, link } = await layout('unfollowed', ['project']);
      // No disk takes a name this long.
      await link('own/mine', join('..', 'project', 'x'.repeat(300)));
      const folders = own(at('own'));
      expect(await rejectionOf(folders.overlaps(at('beside')))).toBeInstanceOf(Error);
      expect(await rejectionOf(folders.holds(at('beside/notes.md')))).toBeInstanceOf(Error);
    });

    test('or with a folder that a target enters and leaves', async () => {
      const { at, link } = await layout('leaves', ['project/sub']);
      await link('own/mine', '../project/sub/../../store');
      expect(await own(at('own')).overlaps(at('project'))).toBe(true);
      expect(await own(at('own')).overlaps(at('beside'))).toBe(false);
    });
  });

  test('either folder that .. after a link can mean', async () => {
    await mkdir(join(root, 'project', 'inner'), { recursive: true });
    const link = join(root, 'inner-link');
    await symlink(join(root, 'project', 'inner'), link);
    // The disk follows the link first, and a program may drop it with the `..`.
    expect(await own(join(root, 'project', 'notes')).overlaps(`${link}/../notes`)).toBe(true);
    expect(await own(join(root, 'linked-plugin')).overlaps(`${link}/../linked-plugin`)).toBe(true);
    expect(await own(home).overlaps(`${link}/../notes`)).toBe(false);
  });

  test('a folder that holds links to nothing', async () => {
    const skills = join(root, 'skills');
    await mkdir(skills);
    await writeFile(join(skills, 'file'), '');
    await symlink(join(skills, 'loop'), join(skills, 'loop'));
    await symlink(join(skills, 'file', 'below'), join(skills, 'below-a-file'));
    expect(await own(skills).overlaps(skills)).toBe(true);
    expect(await own(skills).overlaps(join(root, 'project'))).toBe(false);
  });

  test('a folder around one that does not exist yet', async () => {
    const later = own(join(root, 'project', 'later', 'skills'));
    expect(await later.overlaps(join(root, 'project'))).toBe(true);
    expect(await later.overlaps(join(root, 'project', 'notes'))).toBe(false);
  });

  test('each folder of several', async () => {
    const several = own(join(root, 'linked-plugin'), home);
    expect(await several.overlaps(join(root, 'linked-plugin'))).toBe(true);
    expect(await several.overlaps(join(home, 'agents'))).toBe(true);
    expect(await own().overlaps(home)).toBe(false);
  });
});
