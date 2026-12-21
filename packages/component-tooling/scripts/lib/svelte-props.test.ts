import { describe, expect, it } from 'bun:test';
import { extractPropsFromSvelteAst } from './svelte-props.ts';

describe('Svelte prop bindings', () => {
  it('reads binding names, literals and bindable defaults', () => {
    const source = `<script lang="ts">
      let { role: _role = 'toolbar', count = -1, label = \`Untitled\`,
        selected = $bindable([]), checked = $bindable(), ...rest } = $props();
    </script>`;
    expect(extractPropsFromSvelteAst(source)).toEqual([
      { name: 'role', localName: '_role', defaultValue: 'toolbar', bindable: false },
      { name: 'count', localName: 'count', defaultValue: -1, bindable: false },
      { name: 'label', localName: 'label', defaultValue: 'Untitled', bindable: false },
      { name: 'selected', localName: 'selected', defaultValue: [], bindable: true },
      { name: 'checked', localName: 'checked', defaultValue: undefined, bindable: true },
    ]);
  });

  it('preserves object source for nonliteral values and omits unresolved expressions', () => {
    const source = `<script>let { simple = { x: 1 }, complex = { x: variable }, unresolved = variable } = $props();</script>`;
    expect(extractPropsFromSvelteAst(source)).toEqual([
      { name: 'simple', localName: 'simple', defaultValue: { x: 1 }, bindable: false },
      { name: 'complex', localName: 'complex', defaultValue: '{ x: variable }', bindable: false },
      { name: 'unresolved', localName: 'unresolved', defaultValue: undefined, bindable: false },
    ]);
  });

  it('returns no bindings for markup and non-destructured props', () => {
    expect(extractPropsFromSvelteAst('<p>Hello</p>')).toEqual([]);
    expect(extractPropsFromSvelteAst('<script>let props = $props();</script>')).toEqual([]);
  });
});
