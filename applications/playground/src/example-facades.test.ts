import { expect, test } from 'bun:test';
import { exampleFacadeSource, exampleImports, registerExampleFacade } from './example-facades.ts';

test('facades preserve named, default and namespace imports and reject unsupported imports', () => {
  const imports = exampleImports(`<script lang="ts">
    import { mount as start, type Component } from 'svelte';
    import * as runtime from 'svelte/internal/client';
  </script>`);
  expect(imports?.get('svelte')?.names).toEqual(new Set(['mount']));
  expect(imports?.get('svelte/internal/client')?.namespace).toBe(true);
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
});
