import { expect, test } from 'bun:test';
import {
  exampleFacadeOutputs,
  exampleFacadeSource,
  exampleImports,
  registerExampleFacade,
} from './example-facades.ts';

test('facades preserve named and default imports and reject unsupported imports', () => {
  const imports = exampleImports(`<script lang="ts">
    import { mount as start, type Component } from 'svelte';
  </script>`);
  expect(imports?.get('svelte')?.names).toEqual(new Set(['mount']));
  const facades = new Map();
  const facade = registerExampleFacade(
    facades,
    import.meta.path,
    'svelte',
    imports!.get('svelte')!,
  );
  expect(facade).toBeDefined();
  expect(exampleFacadeSource(facade!)).toContain('export { mount } from "svelte";');
  expect(exampleImports(`<script>import './style.css';</script>`)).toBeNull();
  expect(exampleImports(`<script>const module = import('./module.js');</script>`)).toBeNull();
  expect(
    exampleImports(`<script>import * as Widget from './widget.svelte'; Widget.default;</script>`),
  ).toBeNull();
  expect(
    exampleImports(`<script>import Widget, * as Widgets from './widget.svelte';</script>`),
  ).toBeNull();
  expect(
    exampleImports(`<script lang="ts">import type * as Widget from './widget.svelte';</script>`),
  ).not.toBeNull();
});

test('accepts a facade only when its graph dependency matches the example', () => {
  const example = '/project/example.svelte';
  const facade = {
    path: '/project/facade.js',
    importer: example,
    specifier: 'dependency',
    names: new Set(['value']),
    namespace: false,
    defaultExport: false,
  };
  const index = {
    target: 'browser' as const,
    examples: new Map([[example, new Map([['dependency', facade]])]]),
    facades: new Map([['dependency', facade]]),
  };
  const edge = (path: string) => ({ path, original: 'dependency', kind: 'import-statement' });
  const metadata = {
    inputs: {
      [example]: { imports: [edge('/project/shared.js')] },
      [facade.path]: { imports: [edge('/project/shared.js')] },
    },
    outputs: { './chunks/facade.js': { entryPoint: facade.path } },
  } as unknown as Bun.BuildMetafile;
  expect(exampleFacadeOutputs(index, metadata).get(example)?.get('dependency')).toBe(
    'chunks/facade.js',
  );
  metadata.inputs[facade.path]!.imports[0]!.path = '/project/other.js';
  expect(exampleFacadeOutputs(index, metadata).has(example)).toBe(false);
});

test('omits an unused implicit runtime import while retaining other facades', () => {
  const example = '/project/example.svelte';
  const facade = {
    path: '/project/runtime.js',
    importer: example,
    specifier: 'svelte/internal/flags/legacy',
    names: new Set<string>(),
    namespace: true,
    defaultExport: false,
  };
  expect(exampleFacadeSource(facade)).toContain('export * from "svelte/internal/flags/legacy";');
  const index = {
    target: 'browser' as const,
    examples: new Map([[example, new Map([[facade.specifier, facade]])]]),
    facades: new Map([[facade.specifier, facade]]),
  };
  const metadata = {
    inputs: {
      [example]: { imports: [] },
      [facade.path]: { imports: [{ path: '/project/legacy.js', original: facade.specifier }] },
    },
    outputs: { './chunks/runtime.js': { entryPoint: facade.path } },
  } as unknown as Bun.BuildMetafile;
  expect(exampleFacadeOutputs(index, metadata).get(example)?.size).toBe(0);
});
