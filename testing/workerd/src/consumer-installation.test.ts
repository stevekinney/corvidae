import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findLocalReferences } from './consumer-installation.ts';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'consumer-installation-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function install(name: string, manifest: Record<string, unknown>): Promise<void> {
  const directory = join(root, 'node_modules', name);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name, ...manifest }));
}

test('an installed tree of published versions has no local references', async () => {
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { '@lostgradient/velveteen': '0.1.0' } }),
  );
  await install('@lostgradient/velveteen', {
    version: '0.1.0',
    dependencies: { devalue: '5.9.4' },
    peerDependencies: { svelte: '^5.57.1' },
  });
  await writeFile(
    join(root, 'bun.lock'),
    '"@lostgradient/velveteen": ["@lostgradient/velveteen@0.1.0", ""]',
  );

  expect(await findLocalReferences(root)).toEqual([]);
});

test('reports a workspace, link or file range in the project or an installed package', async () => {
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { '@lostgradient/storage': 'workspace:*' } }),
  );
  await install('@lostgradient/mcp', {
    dependencies: { '@lostgradient/storage': 'link:../storage' },
    optionalDependencies: { pg: 'file:./pg.tgz' },
  });

  const references = await findLocalReferences(root);
  expect(references.toSorted()).toEqual(
    [
      'package.json: dependencies @lostgradient/storage is workspace:*',
      'node_modules/@lostgradient/mcp/package.json: dependencies @lostgradient/storage is link:../storage',
      'node_modules/@lostgradient/mcp/package.json: optionalDependencies pg is file:./pg.tgz',
    ].toSorted(),
  );
});

test('reports a lockfile entry and an installed package that is a symlink', async () => {
  await writeFile(join(root, 'package.json'), JSON.stringify({}));
  await writeFile(
    join(root, 'bun.lock'),
    '"velveteen": ["velveteen@workspace:packages/velveteen"],',
  );
  const target = join(root, 'elsewhere');
  await mkdir(target);
  await mkdir(join(root, 'node_modules/@lostgradient'), { recursive: true });
  await symlink(target, join(root, 'node_modules/@lostgradient/storage'));

  const references = await findLocalReferences(root);
  expect(references.toSorted()).toEqual(
    [
      'bun.lock: "velveteen": ["velveteen@workspace:packages/velveteen"],',
      'node_modules/@lostgradient/storage is a symlink',
    ].toSorted(),
  );
});
