import { afterAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DiscoveredComponent } from './discover.ts';
import { readPreparedComponentFacts } from './prepared-component-facts.ts';

const scratch = resolve(import.meta.dir, '../../../tmp/chef/cinder-g');
await mkdir(scratch, { recursive: true });
const root = await mkdtemp(join(scratch, 'facts-'));
afterAll(() => rm(root, { recursive: true, force: true }));
await writeFile(join(root, 'package.json'), '{}');
await mkdir(join(root, '.metadata'));
const definition = (name: string): DiscoveredComponent => ({
  name,
  filePath: join(root, 'src', name, `${name}.svelte`),
  importPath: '@example',
  source: {} as DiscoveredComponent['source'],
});
const manifest = (name: string) => ({
  name,
  kebabName: name,
  file: `src/${name}/${name}.svelte`,
  importPath: '@example',
  props: [
    { name: 'value', bindable: true, optional: true, control: { kind: 'text' }, defaultValue: '' },
  ],
});

test('reads multiple prepared components and preserves bindability and compound state', async () => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({
      alpha: { playground: manifest('alpha') },
      beta: { playground: { ...manifest('beta'), isCompound: true } },
    }),
  );
  const result = await readPreparedComponentFacts([definition('alpha'), definition('beta')]);
  expect(result[0]?.props[0]?.bindable).toBe(true);
  expect(result[1]?.isCompound).toBe(true);
});

test('rejects missing and malformed prepared entries', async () => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({
      alpha: { playground: { ...manifest('alpha'), props: [{ name: 'bad' }] } },
    }),
  );
  await expect(readPreparedComponentFacts([definition('alpha')])).rejects.toThrow();
  await writeFile(join(root, '.metadata/component-facts.json'), '{}');
  await expect(readPreparedComponentFacts([definition('alpha')])).rejects.toThrow(
    'missing prepared',
  );
});

test.each([
  null,
  42,
  [],
  { ...manifest('alpha'), props: null },
  {
    ...manifest('alpha'),
    props: [{ name: 'value', bindable: 'yes', optional: true, control: { kind: 'text' } }],
  },
  {
    ...manifest('alpha'),
    props: [
      { name: 'value', bindable: true, optional: true, control: { kind: 'select', options: [42] } },
    ],
  },
  { ...manifest('alpha'), isCompound: 'yes' },
].map((value) => [value]))('rejects malformed prepared manifest: %p', async (value) => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({ alpha: { playground: value } }),
  );
  await expect(readPreparedComponentFacts([definition('alpha')])).rejects.toThrow();
});
