import { describe, expect, it } from 'bun:test';
import { extractPropsFromSvelteAst } from './svelte-props.ts';

describe('Svelte prop bindings', () => {
  it('reads binding names, literals and bindable defaults', () => {
    const source = `<script lang="ts">
      let { role: _role = 'toolbar', count = -1, label = \`Untitled\`,
        selected = $bindable([]), checked = $bindable(), ...rest } = $props();
    </script>`;
    expect(extractPropsFromSvelteAst(source).bindings).toEqual([
      {
        name: 'role',
        defaultProvenance: 'static',
        localName: '_role',
        defaultValue: 'toolbar',
        bindable: false,
      },
      {
        name: 'count',
        defaultProvenance: 'static',
        localName: 'count',
        defaultValue: -1,
        bindable: false,
      },
      {
        name: 'label',
        defaultProvenance: 'static',
        localName: 'label',
        defaultValue: 'Untitled',
        bindable: false,
      },
      {
        name: 'selected',
        defaultProvenance: 'static',
        localName: 'selected',
        defaultValue: [],
        bindable: true,
      },
      {
        name: 'checked',
        defaultProvenance: 'bindable-empty',
        localName: 'checked',
        defaultValue: undefined,
        bindable: true,
      },
    ]);
  });

  it('preserves object source for nonliteral values and omits unresolved expressions', () => {
    const source = `<script>let { simple = { x: 1 }, complex = { x: variable }, unresolved = variable } = $props();</script>`;
    expect(extractPropsFromSvelteAst(source).bindings).toEqual([
      {
        name: 'simple',
        defaultProvenance: 'static',
        localName: 'simple',
        defaultValue: { x: 1 },
        bindable: false,
      },
      {
        name: 'complex',
        defaultProvenance: 'raw-expression',
        localName: 'complex',
        defaultValue: undefined,
        defaultExpression: '{ x: variable }',
        bindable: false,
      },
      {
        name: 'unresolved',
        defaultProvenance: 'contextual',
        localName: 'unresolved',
        defaultValue: undefined,
        defaultExpression: 'variable',
        bindable: false,
      },
    ]);
  });

  it('returns no bindings for markup and non-destructured props', () => {
    expect(extractPropsFromSvelteAst('<p>Hello</p>').bindings).toEqual([]);
    expect(extractPropsFromSvelteAst('<script>let props = $props();</script>').bindings).toEqual(
      [],
    );
  });

  it('distinguishes missing, contextual and nonliteral bindable defaults', () => {
    const source = `<script>let { missing, dynamic = getValue(), list = $bindable([item]), fixed = $bindable(1) } = $props();</script>`;
    expect(
      extractPropsFromSvelteAst(source).bindings.map(({ name, defaultProvenance }) => [
        name,
        defaultProvenance,
      ]),
    ).toEqual([
      ['missing', 'absent'],
      ['dynamic', 'contextual'],
      ['list', 'raw-expression'],
      ['fixed', 'static'],
    ]);
  });
});
