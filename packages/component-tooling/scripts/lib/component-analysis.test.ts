import { afterAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Project } from 'ts-morph';
import { analyzeComponent } from './component-analysis.ts';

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
