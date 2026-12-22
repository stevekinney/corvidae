import { throwingRejectionOf } from '@lostgradient/testing';
import { afterAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DiscoveredComponent } from './discover.ts';
import {
  affectedVariableOwners,
  classifyComponentChanges,
  componentDependencyIndex,
  createPreparedFactsReader,
  jsonTypeSurface,
  readPreparedComponentFacts,
  tokenTypeInputs,
} from './prepared-component-facts.ts';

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

test('selects only components whose own CSS changed without selecting type analysis', () => {
  const button = definition('button');
  const chart = definition('chart');
  const css = join(root, 'src/button/button.css');
  expect(affectedVariableOwners([button, chart], new Set([css]))).toEqual(new Set(['button']));
  const change = classifyComponentChanges(new Set([css]), false, new Map(), []);
  expect(change.owners.size).toBe(0);
  expect(change.unknown).toBe(false);
});

test('token value edits keep the JSON type surface, while shape changes and mixed type edits select owners', () => {
  const token = join(root, 'foundation.tokens.json');
  const type = join(root, 'button.types.ts');
  const index = new Map([
    [token, new Set(['chat', 'terminal'])],
    [type, new Set(['button'])],
  ]);
  const old = jsonTypeSurface({ space: { $value: { value: 0.125, unit: 'rem' } } });
  const valueOnly = jsonTypeSurface({ space: { $value: { value: 0.126, unit: 'rem' } } });
  const changedShape = jsonTypeSurface({ space: { $value: { value: '0.126', unit: 'rem' } } });
  const previous = new Map([[token, old]]);
  const unchanged = tokenTypeInputs(
    new Set([token]),
    index,
    previous,
    new Map([[token, valueOnly]]),
  );
  expect(unchanged.size).toBe(0);
  const mixed = classifyComponentChanges(new Set([type, ...unchanged]), false, index, []);
  expect(mixed.owners).toEqual(new Set(['button']));
  const changed = tokenTypeInputs(
    new Set([token]),
    index,
    previous,
    new Map([[token, changedShape]]),
  );
  expect(classifyComponentChanges(changed, false, index, []).owners).toEqual(
    new Set(['chat', 'terminal']),
  );
  expect(
    tokenTypeInputs(new Set([token]), index, new Map(), new Map([[token, valueOnly]])),
  ).toEqual(new Set([token]));
});

test('a playground edit rebuilds its document without refreshing unrelated component types', () => {
  const shell = join(import.meta.dirname, 'shell-app', 'theme-workbench.svelte');
  const source = join(root, 'src/button/button.svelte');
  const index = new Map([[source, new Set(['button'])]]);
  const changed = classifyComponentChanges(new Set([shell]), false, index, []);
  expect(changed.unknown).toBe(false);
  expect(changed.owners.size).toBe(0);
  expect(changed.other).toEqual(new Set([shell]));

  const mixed = classifyComponentChanges(new Set([shell, source]), false, index, []);
  expect(mixed.unknown).toBe(false);
  expect(mixed.owners).toEqual(new Set(['button']));
  expect(classifyComponentChanges(new Set([shell]), true, index, []).unknown).toBe(true);
});

test('keeps atomic example saves and helper changes out of component type analysis', () => {
  const exampleRoot = join(root, 'examples');
  const scenario = join(exampleRoot, 'button/examples/primary.example.svelte');
  const temporary = `${scenario}.bench-tmp`;
  const helper = join(exampleRoot, 'button/examples/support.ts');
  const source = join(root, 'src/button/button.types.ts');
  const sourceTemporary = `${source}.swp`;
  const result = classifyComponentChanges(
    new Set([scenario, temporary, helper, source, sourceTemporary]),
    false,
    new Map([[source, new Set(['button'])]]),
    [exampleRoot],
  );
  expect(result.unknown).toBe(false);
  expect(result.owners).toEqual(new Set(['button']));
  expect(result.examples).toEqual(new Map([['button', new Set(['primary'])]]));
  expect(result.other).toEqual(new Set([temporary, helper, sourceTemporary]));
  expect(
    classifyComponentChanges(new Set([join(root, 'unidentified.ts')]), false, new Map(), [
      exampleRoot,
    ]).unknown,
  ).toBe(true);
});

test('an atomic example title and body replacement refreshes only that scenario', async () => {
  const exampleRoot = join(root, 'atomic-examples');
  const directory = join(exampleRoot, 'button/examples');
  const scenario = join(directory, 'primary.example.svelte');
  const temporary = `${scenario}.bench-tmp`;
  await mkdir(directory, { recursive: true });
  await writeFile(scenario, '<script module>export const title = "Before";</script><p>Before</p>');
  const updated = '<script module>export const title = "After";</script><p>After</p>';
  await writeFile(temporary, updated);
  await rename(temporary, scenario);
  const change = classifyComponentChanges(new Set([temporary, scenario]), false, new Map(), [
    exampleRoot,
  ]);
  expect(await readFile(scenario, 'utf8')).toBe(updated);
  expect(change.examples).toEqual(new Map([['button', new Set(['primary'])]]));
  expect(change.owners.size).toBe(0);
  expect(change.unknown).toBe(false);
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

test('maps shared types and direct edits to their owners while keeping scenario edits distinct', async () => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({
      button: { dependencies: ['src/button/button.svelte', 'src/button/button.types.ts'] },
      'line-chart': {
        dependencies: ['src/line-chart/line-chart.svelte', 'src/shared/chart.types.ts'],
      },
      'bar-chart': {
        dependencies: ['src/bar-chart/bar-chart.svelte', 'src/shared/chart.types.ts'],
      },
    }),
  );
  const index = await componentDependencyIndex(
    [definition('button'), definition('line-chart'), definition('bar-chart')],
    root,
  );
  const examples = join(root, 'examples');
  const result = classifyComponentChanges(
    new Set([
      join(root, 'src/shared/chart.types.ts'),
      join(root, 'src/button/button.types.ts'),
      join(examples, 'button/examples/primary.example.svelte'),
      join(root, 'src/button/button.css'),
    ]),
    false,
    index,
    [examples],
  );
  expect(result.owners).toEqual(new Set(['line-chart', 'bar-chart', 'button']));
  expect(result.examples).toEqual(new Map([['button', new Set(['primary'])]]));
  expect(result.other).toEqual(new Set([join(root, 'src/button/button.css')]));
  expect(result.unknown).toBe(false);
  expect(
    classifyComponentChanges(new Set([join(root, 'src/new.ts')]), false, index, [examples]).unknown,
  ).toBe(true);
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

test('shares a startup observation across projections and refreshes on a new observation', async () => {
  const path = join(root, '.metadata/component-facts.json');
  await writeFile(
    path,
    JSON.stringify({ alpha: { dependencies: ['old.ts'], playground: manifest('alpha') } }),
  );
  const read = createPreparedFactsReader();
  const definitions = [definition('alpha')];
  const index = await componentDependencyIndex(definitions, root, read);
  await writeFile(
    path,
    JSON.stringify({ alpha: { dependencies: ['new.ts'], playground: manifest('new') } }),
  );
  expect(index.has(join(root, 'old.ts'))).toBe(true);
  const observed = await readPreparedComponentFacts(definitions, read);
  const updatedIndex = await componentDependencyIndex(definitions, root);
  expect(observed[0]?.kebabName).toBe('alpha');
  expect(updatedIndex.has(join(root, 'new.ts'))).toBe(true);
  expect(await throwingRejectionOf(readPreparedComponentFacts(definitions))).toThrow(
    'missing prepared',
  );
});

test('shared observations validate both projections independently', async () => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({ alpha: { dependencies: ['old.ts'], playground: { name: 'invalid' } } }),
  );
  const read = createPreparedFactsReader();
  await componentDependencyIndex([definition('alpha')], root, read);
  expect(
    await throwingRejectionOf(readPreparedComponentFacts([definition('alpha')], read)),
  ).toThrow();
});

test('rejects missing and malformed prepared entries', async () => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({
      alpha: { playground: { ...manifest('alpha'), props: [{ name: 'bad' }] } },
    }),
  );
  expect(await throwingRejectionOf(readPreparedComponentFacts([definition('alpha')]))).toThrow();
  await writeFile(join(root, '.metadata/component-facts.json'), '{}');
  expect(await throwingRejectionOf(readPreparedComponentFacts([definition('alpha')]))).toThrow(
    'missing prepared',
  );
});

test.each(
  [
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
        {
          name: 'value',
          bindable: true,
          optional: true,
          control: { kind: 'select', options: [42] },
        },
      ],
    },
    { ...manifest('alpha'), isCompound: 'yes' },
  ].map((value) => [value]),
)('rejects malformed prepared manifest: %p', async (value) => {
  await writeFile(
    join(root, '.metadata/component-facts.json'),
    JSON.stringify({ alpha: { playground: value } }),
  );
  expect(await throwingRejectionOf(readPreparedComponentFacts([definition('alpha')]))).toThrow();
});
