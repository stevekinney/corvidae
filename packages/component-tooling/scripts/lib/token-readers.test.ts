import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { buildTokenReaders } from './token-readers.ts';

const CINDER_ROOT = join(import.meta.dir, '../../../../components/core');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A component package of `files` (paths from its root), with foundation's partials beside it. */
function packageOf(files: Record<string, string>): { root: string; partials: string } {
  const base = mkdtempSync(join(tmpdir(), 'cinder-token-readers-'));
  roots.push(base);
  const root = join(base, 'package');
  const partials = join(base, 'partials');
  mkdirSync(partials, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    const target = path.startsWith('partials/') ? join(base, path) : join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return { root, partials };
}

/** The two files that make a directory a component. */
const component = (name: string, extra: Record<string, string> = {}): Record<string, string> => ({
  [`src/components/${name}/${name}.svelte`]: '<div></div>',
  [`src/components/${name}/${name}.types.ts`]: 'export {};',
  ...extra,
});

describe('the tokens a component reads', () => {
  test('reads var() with and without a fallback, and not a declaration or a private property', async () => {
    const { root, partials } = packageOf(
      component('box', {
        'src/components/box/box.css': `.box {
          --cinder-box-radius: 4px;
          --_cinder-private: 1px;
          color: var(--cinder-text-default);
          padding: var(--cinder-space-2, 8px) calc(var(--cinder-space-3) * 2);
          border-radius: var(--cinder-box-radius);
          margin: var(--_cinder-private);
        } /* var(--cinder-in-a-comment) */`,
      }),
    );
    const { components } = await buildTokenReaders(root, partials);
    expect(components['box']).toEqual([
      '--cinder-box-radius',
      '--cinder-space-2',
      '--cinder-space-3',
      '--cinder-text-default',
    ]);
  });

  test('follows an @import, by relative path and by the foundation specifier, to any depth', async () => {
    const { root, partials } = packageOf({
      ...component('field', {
        'src/components/field/field.css': `@import '../frame/frame.css';
          @import '@lostgradient/foundation/components/_shared.css';
          .field { color: var(--cinder-text-default); }`,
      }),
      'src/components/frame/frame.css': `@import './deeper.css'; .frame { gap: var(--cinder-space-1); }`,
      'src/components/frame/deeper.css': '.deeper { gap: var(--cinder-space-9); }',
      'partials/_shared.css': '.s { border-color: var(--cinder-border-control); }',
    });
    const { components } = await buildTokenReaders(root, partials);
    expect(components['field']).toEqual([
      '--cinder-border-control',
      '--cinder-space-1',
      '--cinder-space-9',
      '--cinder-text-default',
    ]);
  });

  test('follows a shared partial the markup names by its class, and not one it only mentions in a test', async () => {
    const { root, partials } = packageOf({
      ...component('select', {
        'src/components/select/select.svelte':
          '<button class="cinder-_frame cinder-select"></button>',
        'src/components/select/select.css': '.cinder-select { color: var(--cinder-text-default); }',
        'src/components/select/select.test.ts': "expect(html).toContain('cinder-_other');",
      }),
      'partials/_frame.css':
        '.cinder-_frame { background: var(--cinder-control-background-disabled); }',
      'partials/_other.css': '.cinder-_other { color: var(--cinder-text-muted); }',
    });
    const { components } = await buildTokenReaders(root, partials);
    expect(components['select']).toEqual([
      '--cinder-control-background-disabled',
      '--cinder-text-default',
    ]);
  });

  test('reads the <style> block of a Svelte file, and skips examples and fixtures', async () => {
    const { root, partials } = packageOf(
      component('panel', {
        'src/components/panel/inner/inner.svelte':
          '<p></p><style>p { color: var(--cinder-text-subtle); }</style>',
        'src/components/panel/examples/demo.svelte':
          '<style>p { color: var(--cinder-text-example); }</style>',
        'src/components/panel/panel.fixture.svelte':
          '<style>p { color: var(--cinder-text-fixture); }</style>',
      }),
    );
    const { components } = await buildTokenReaders(root, partials);
    expect(components['panel']).toEqual(['--cinder-text-subtle']);
  });

  test('lists a component that reads nothing, so a missing entry means a missing component', async () => {
    const { root, partials } = packageOf(component('bare'));
    const { components } = await buildTokenReaders(root, partials);
    expect(components).toEqual({ bare: [] });
  });
});

describe('the token readers of Cinder', () => {
  test('carry --cinder-control-background-disabled to every field component, shared partial included', async () => {
    const { components } = await buildTokenReaders(CINDER_ROOT);
    const readers = Object.entries(components)
      .filter(([, tokens]) => tokens.includes('--cinder-control-background-disabled'))
      .map(([id]) => id);
    // Each of these paints its own disabled fill (`input.css`, `textarea.css` and the like) or takes
    // it from `_input-frame.css`, which Select, Textarea and MultiSelect name by class.
    for (const id of [
      'input',
      'textarea',
      'select',
      'multi-select',
      'combobox',
      'tag-input',
      'pin-input',
      'date-range-field',
      'markdown-field',
      'checkbox',
      'radio-group',
    ]) {
      expect(readers).toContain(id);
    }
  });

  test('reach MarkdownField only through the shared input frame', async () => {
    const { components } = await buildTokenReaders(CINDER_ROOT);
    // MarkdownField's own stylesheet never names the token: `_input-frame.css` brings it.
    const own = await Bun.file(
      join(CINDER_ROOT, 'src/components/markdown-field/markdown-field.css'),
    ).text();
    expect(own).not.toContain('--cinder-control-background-disabled');
    expect(components['markdown-field']).toContain('--cinder-control-background-disabled');
  });
});
