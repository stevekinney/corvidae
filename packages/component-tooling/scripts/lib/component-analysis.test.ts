import { afterAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Project } from 'ts-morph';
import { analyzeComponent } from './component-analysis.ts';
import { analyzeSharedComponent } from './shared-component-analysis.ts';

const repositoryRoot = resolve(import.meta.dir, '../../../..');
const scratch = join(repositoryRoot, 'tmp/chef/cinder-e');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(join(scratch, 'analysis-test-'));
afterAll(() => rm(directory, { recursive: true, force: true }));

test('analyzes bindings, imported types, documentation and source dependencies', async () => {
  const file = join(directory, 'widget.svelte');
  await writeFile(
    file,
    `<script lang="ts">
    let { label = 'hello', value = $bindable(), role: _role } = $props();
  </script>`,
  );
  await writeFile(
    join(directory, 'widget.types.ts'),
    `import type { Shared } from './shared';
    export type WidgetProps = Shared & {
      /** Current value. */
      value?: number;
      role?: string
    };
  `,
  );
  await writeFile(
    join(directory, 'shared.ts'),
    `export type Shared = {
    /** Label text. */
    label: string
  };`,
  );
  await writeFile(join(directory, 'index.ts'), 'export const Widget = Object.assign(Root, {});');
  const project = new Project({ compilerOptions: { types: [] } });
  const result = await analyzeComponent(file, { project, repositoryRoot, importPath: '@example' });
  expect(result.props).toEqual([
    {
      name: 'label',
      control: { kind: 'text' },
      bindable: false,
      optional: false,
      defaultValue: 'hello',
      description: 'Label text.',
    },
    {
      name: 'value',
      control: { kind: 'number' },
      bindable: true,
      optional: true,
      description: 'Current value.',
    },
  ]);
  expect(result.isCompound).toBe(true);
  expect(result.dependencies).toContain(join(dirname(result.file), 'shared.ts'));
  expect(result.dependencies).toContain(result.file);
  expect(result.dependencies.every((path) => !path.startsWith('/'))).toBe(true);
});

test('produces schema and playground projections with private default provenance', async () => {
  const file = join(directory, 'example.svelte');
  await writeFile(
    file,
    `<script lang="ts">let { size = 1, onSelect, callbacks } = $props();</script>`,
  );
  await writeFile(
    join(directory, 'example.types.ts'),
    `export type ExampleProps = {
    /** @default 2 */
    size?: number;
    onSelect: () => void;
    callbacks: Array<() => void>;
  };`,
  );
  const result = await analyzeSharedComponent({
    filePath: file,
    repositoryRoot,
    importPath: '@example',
  });
  expect(result.schema.properties['size']?.default).toBe(2);
  expect(result.playground.props.find((prop) => prop.name === 'size')?.defaultValue).toBe(2);
  expect(result.facts.rawPlayground.props.find((prop) => prop.name === 'size')?.defaultValue).toBe(
    1,
  );
  expect(result.facts.bindings.find((prop) => prop.name === 'size')?.defaultProvenance).toBe(
    'static',
  );
  expect(
    result.schema.metadata?.unsupportedProps?.find((prop) => prop.name === 'onSelect')?.reason,
  ).toBe('function-or-snippet');
  expect(result.playground.isCompound).toBe(true);
  expect(result.playground.props.find((prop) => prop.name === 'callbacks')?.control).toEqual({
    kind: 'array',
    element: { kind: 'opaque', rawType: '() => void' },
    rawType: 'Array<() => void>',
  });
  expect(JSON.parse(JSON.stringify(result.facts))).toBeDefined();
});

test('reusing a types file preserves analysis and dependency inventory', async () => {
  const file = join(directory, 'reuse.svelte');
  const body = `<script lang="ts">let { label = 'hello' } = $props();</script>`;
  const module = `export type { ReuseProps } from './reuse.types.ts';`;
  await writeFile(
    join(directory, 'reuse.types.ts'),
    `import type { Shared } from './reuse-shared'; export type ReuseProps = Shared;`,
  );
  await writeFile(
    join(directory, 'reuse-shared.ts'),
    `export type Shared = { /** Label. */ label?: string };`,
  );
  const analyze = () =>
    analyzeSharedComponent({ filePath: file, repositoryRoot, importPath: '@example' });
  await writeFile(file, `<script module lang="ts">${module}</script>${body}`);
  const reused = await analyze();
  await writeFile(file, `<script module lang="ts">${module} export {};</script>${body}`);
  const synthetic = await analyze();
  expect(reused).toEqual(synthetic);
  await writeFile(join(directory, 'reuse-helper.ts'), 'export const helper = 1;');
  await writeFile(
    file,
    `<script module lang="ts">${module} export { helper } from './reuse-helper.ts';</script>${body}`,
  );
  const withHelper = await analyze();
  expect(withHelper.facts.dependencies).toContain(
    join(dirname(withHelper.facts.rawPlayground.file), 'reuse-helper.ts'),
  );
});

test('does not project dynamic expressions as literal defaults', async () => {
  const file = join(directory, 'dynamic.svelte');
  await writeFile(
    file,
    `<script>let { value = $bindable([initial]), options = { key: initial }, nested = { list: [initial] }, staticList = ['a', 'b'], bound = $bindable([1, 2]), empty = $bindable([]), absent = $bindable() } = $props();</script>`,
  );
  await writeFile(
    join(directory, 'dynamic.types.ts'),
    `export type DynamicProps = {
    value?: string[]; options?: object; nested?: object; staticList?: string[]; bound?: number[]; empty?: string[]; absent?: string[];
  };`,
  );
  const result = await analyzeSharedComponent({
    filePath: file,
    repositoryRoot,
    importPath: '@example',
  });
  for (const name of ['value', 'options', 'nested']) {
    expect(result.playground.props.find((prop) => prop.name === name)).not.toHaveProperty(
      'defaultValue',
    );
    expect(result.facts.bindings.find((prop) => prop.name === name)?.defaultProvenance).toBe(
      'raw-expression',
    );
  }
  expect(result.facts.bindings.find((prop) => prop.name === 'value')?.defaultExpression).toBe(
    '$bindable([initial])',
  );
  expect(result.facts.bindings.find((prop) => prop.name === 'value')?.defaultValue).toBeUndefined();
  expect(result.playground.props.find((prop) => prop.name === 'staticList')?.defaultValue).toEqual([
    'a',
    'b',
  ]);
  expect(result.playground.props.find((prop) => prop.name === 'bound')?.defaultValue).toEqual([
    1, 2,
  ]);
  expect(result.playground.props.find((prop) => prop.name === 'empty')?.defaultValue).toEqual([]);
  expect(result.playground.props.find((prop) => prop.name === 'absent')).not.toHaveProperty(
    'defaultValue',
  );
});
