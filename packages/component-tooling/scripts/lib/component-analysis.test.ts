import { afterAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { Project } from 'ts-morph';
import { analyzeComponent } from './component-analysis.ts';
import { mergeTypeTexts } from './component-type-helpers.ts';
import { analyzeSharedComponent } from './shared-component-analysis.ts';

const repositoryRoot = resolve(import.meta.dir, '../../../..');
const scratch = join(repositoryRoot, 'tmp/chef/cinder-g');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(join(scratch, 'analysis-test-'));
afterAll(() => rm(directory, { recursive: true, force: true }));

test('workspace analysis uses source with or without materialized declarations', async () => {
  const root = join(directory, 'workspace-source');
  const component = join(root, 'components/owner/src/components/owner');
  const dependency = join(root, 'components/fixture');
  const linkParent = join(root, 'node_modules/@lostgradient');
  await mkdir(component, { recursive: true });
  await mkdir(join(dependency, 'src'), { recursive: true });
  await mkdir(linkParent, { recursive: true });
  await writeFile(
    join(dependency, 'package.json'),
    JSON.stringify({
      name: '@lostgradient/fixture',
      exports: { './handler.ts': { types: './.types/handler.d.ts', default: './src/handler.ts' } },
    }),
  );
  await symlink(dependency, join(linkParent, 'fixture'));
  const dependencySource = join(dependency, 'src/handler.ts');
  await writeFile(dependencySource, 'export type Handler = (value: string) => void;');
  const file = join(component, 'owner.svelte');
  await writeFile(file, '<script lang="ts">let { onChange } = $props();</script>');
  await writeFile(
    join(component, 'owner.types.ts'),
    "import type { Handler } from '@lostgradient/fixture/handler.ts'; export type OwnerProps = { onChange?: Handler };",
  );
  const analyze = () =>
    analyzeSharedComponent({ filePath: file, repositoryRoot: root, importPath: '@example' });
  const cold = await analyze();
  await mkdir(join(dependency, '.types'), { recursive: true });
  await writeFile(
    join(dependency, '.types/handler.d.ts'),
    'export type Handler = (value: number) => void;',
  );
  const materialized = await analyze();
  expect(materialized).toEqual(cold);
  expect(materialized.facts.dependencies).toContain(relative(root, dependencySource));
  expect(materialized.facts.dependencies.some((path) => path.split('/').includes('.types'))).toBe(
    false,
  );
});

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

test('a component that forwards its remaining props keeps the public controls and runtime defaults', async () => {
  const component = 'components/select/src/components/select';
  const { playground, facts } = await analyzeSharedComponent({
    filePath: join(repositoryRoot, component, 'select.svelte'),
    repositoryRoot,
    importPath: '@lostgradient/cinder/select',
  });
  const props = new Map(playground.props.map((prop) => [prop.name, prop]));
  expect(props.get('value')?.bindable).toBe(true);
  expect(props.get('presentation')?.defaultValue).toBe('native');
  expect(props.get('loading')?.defaultValue).toBe(false);
  expect(props.get('labelVisible')?.defaultValue).toBe(true);
  expect(props.get('options')?.optional).toBe(false);
  expect(props.has('SelectListbox')).toBe(false);
  expect(facts.dependencies).toContain(component + '/select-control.svelte');
});

test('a wrapper owns binding permissions and overrides even when the child destructures more props', async () => {
  const file = join(directory, 'wrapper.svelte');
  await writeFile(
    file,
    `<script>
    import Inner from './inner.svelte';
    let { size = 'small', ...remaining } = $props();
  </script>
  <Inner {...remaining} size={size} disabled={true} />`,
  );
  await writeFile(
    join(directory, 'wrapper.types.ts'),
    `export type WrapperProps = {
    value?: string; size?: string; disabled?: boolean;
  };`,
  );
  await writeFile(
    join(directory, 'inner.svelte'),
    `<script>let { value = $bindable('start'), size = 'large', disabled, internal } = $props();</script>`,
  );
  const { playground } = await analyzeSharedComponent({
    filePath: file,
    repositoryRoot,
    importPath: '@example',
  });
  expect(
    playground.props.map(({ name, defaultValue, bindable }) => [name, defaultValue, bindable]),
  ).toEqual([
    ['value', 'start', false],
    ['size', 'small', false],
  ]);
});

test('editor wrappers expose their required inputs and child defaults without adding bindings', async () => {
  for (const [path, property, value, bound] of [
    [
      'editor/src/lib/components/review-editor/review-editor',
      'mode',
      'edit',
      ['original', 'value', 'threads'],
    ],
    [
      'json-schema-editor/src/components/json-schema-editor/json-schema-editor',
      'variant',
      'document',
      ['view'],
    ],
  ] as const) {
    const { playground } = await analyzeSharedComponent({
      filePath: join(repositoryRoot, 'components', path + '.svelte'),
      repositoryRoot,
      importPath: '@example',
    });
    expect(playground.props.find((prop) => prop.name === 'id')?.optional).toBe(false);
    expect(playground.props.find((prop) => prop.name === property)?.defaultValue).toBe(value);
    expect(playground.props.filter((prop) => prop.bindable).map((prop) => prop.name)).toEqual([
      ...bound,
    ]);
  }
});

test('a prop whose union arms type it differently lists what every arm accepts', async () => {
  const file = join(directory, 'label.svelte');
  await writeFile(file, `<script lang="ts">let { mode = 'display', value } = $props();</script>`);
  await writeFile(
    join(directory, 'label.types.ts'),
    `type Shared = { id?: string };
    export type LabelProps =
      | (Shared & { mode?: 'display'; value?: undefined })
      | (Shared & { mode: 'toggle'; value: number })
      | (Shared & { mode: 'removable'; value: string });`,
  );
  const { props } = await analyzeComponent(file, {
    project: new Project(),
    repositoryRoot: directory,
    importPath: '@example/label',
  });
  expect(props.map((prop) => prop.control)).toEqual([
    { kind: 'unknown', rawType: "'display' | 'toggle' | 'removable'" },
    { kind: 'unknown', rawType: 'number | string' },
  ]);
  expect(props.every((prop) => prop.optional)).toBe(true);
});

test.each([
  [['false', 'true'], 'boolean'],
  [['never', 'FormAction'], 'FormAction'],
  [["'sm' | 'md' | undefined", "'sm' | 'md' | undefined"], "'sm' | 'md'"],
  [['T | undefined', 'Set<T> | undefined'], 'T | Set<T>'],
  [['undefined', '((event: MouseEvent) => void) | undefined'], '((event: MouseEvent) => void)'],
  [['() => string | undefined', 'undefined'], '() => string | undefined'],
  [['() => void', '(value: number) => void'], '(() => void) | ((value: number) => void)'],
  [['undefined', 'undefined'], '?'],
])('merges the type texts %j as %s', (texts, merged) => {
  expect(mergeTypeTexts(texts)).toBe(merged);
});
