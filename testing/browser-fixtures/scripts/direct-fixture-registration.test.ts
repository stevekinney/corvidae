import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  prepareManifest,
  type ManifestLayout,
} from '@lostgradient/testing/browser/prepare-manifest';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import {
  assertDirectFixturesRegistered,
  defaultManifestLayout,
  hostEntryPath,
  registeredComponentSlugs,
} from './prepare-manifest.ts';

let directory: string;
let layout: ManifestLayout;
let restoreLog: () => void;

async function write(path: string, contents: string): Promise<void> {
  await mkdir(dirname(join(directory, path)), { recursive: true });
  await Bun.write(join(directory, path), contents);
}

const hostEntry = (slugs: string[]) =>
  `const components: Record<string, unknown> = {\n${slugs.map((slug) => `  '${slug}': 1,`).join('\n')}\n};\n`;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'corvidae-direct-fixtures-'));
  await write(
    'roots/cinder/widget/widget-fixtures.ts',
    "export default [{ name: 'primary', props: { label: 'primary' } }];\n",
  );
  await write(
    'roots/cinder/framed/framed-fixtures.ts',
    "export default [{ name: 'primary', host: './framed.fixture.svelte' }];\n",
  );
  await write('roots/cinder/framed/framed.fixture.svelte', '<p>framed</p>\n');
  layout = {
    repositoryRoot: directory,
    fixtureRoots: [join(directory, 'roots/cinder')],
    sourceRoot: join(directory, 'src'),
    appFixtureRoots: [],
    appFixtureDeclarations: {},
    codeInputs: [],
    outputDirectory: join(directory, '.playwright'),
  };
  const spy = spyOn(process.stdout, 'write').mockImplementation(() => true);
  restoreLog = () => spy.mockRestore();
  await prepareManifest(layout);
});

afterEach(async () => {
  restoreLog();
  await rm(directory, { recursive: true, force: true });
});

test('a direct fixture whose slug is missing from the components map fails, naming the slug and the registry', async () => {
  await write('src/main.ts', hostEntry(['other']));
  const error = await rejectionOf(
    assertDirectFixturesRegistered(layout, join(directory, 'src/main.ts')),
  );
  expect(String(error)).toContain("Direct fixture 'widget'");
  expect(String(error)).toContain('roots/cinder/widget/widget-fixtures.ts');
  expect(String(error)).toContain("Component 'widget' was not found");
  // A fixture with a host mounts its own component, so its slug needs no entry.
  expect(String(error)).not.toContain("'framed'");
});

test('a direct fixture whose slug is registered passes', async () => {
  await write('src/main.ts', hostEntry(['widget']));
  await assertDirectFixturesRegistered(layout, join(directory, 'src/main.ts'));
});

test('a host entry with no components map fails instead of matching nothing', () => {
  expect(() => registeredComponentSlugs('export const other = {};\n')).toThrow(
    'No `components` map',
  );
});

test("the repository's own registries register every direct fixture", async () => {
  expect(await prepareManifest(defaultManifestLayout)).toBeOneOf(['current', 'prepared']);
  await assertDirectFixturesRegistered(defaultManifestLayout, hostEntryPath);
});
