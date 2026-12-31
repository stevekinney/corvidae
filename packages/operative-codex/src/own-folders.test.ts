/** Which paths are in a folder of the host's own, with real folders and links. */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

  test('rejects when the folders cannot be read', async () => {
    const unknown = createOwnFolders(async () => {
      throw new Error('The list cannot be read.');
    });
    const unread = { message: 'The list cannot be read.' };
    expect(await rejectionOf(unknown.holds(join(root, 'new.md')))).toMatchObject(unread);
    expect(await rejectionOf(unknown.overlaps(root))).toMatchObject(unread);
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
