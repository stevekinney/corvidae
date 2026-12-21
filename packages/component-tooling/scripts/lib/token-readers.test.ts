import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { rejectionOf } from '@lostgradient/testing';

import { buildCinderTokenReaders, buildTokenReaders, joinTokenReaders } from './token-readers.ts';

describe('joining family token readers', () => {
  test('reads an unpublished family result from staging', async () => {
    const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-d');
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, 'staged-family-'));
    try {
      const core = join(root, 'core');
      const family = join(root, 'button');
      const staged = join(root, 'stage');
      mkdirSync(core, { recursive: true });
      mkdirSync(join(family, 'src/components/button'), { recursive: true });
      mkdirSync(staged, { recursive: true });
      writeFileSync(
        join(core, 'package.json'),
        JSON.stringify({ dependencies: { '@lostgradient/button': 'workspace:*' } }),
      );
      writeFileSync(
        join(family, 'package.json'),
        JSON.stringify({ name: '@lostgradient/button', components: ['button'] }),
      );
      writeFileSync(join(family, 'src/components/button/button.svelte'), '<button />');
      writeFileSync(
        join(staged, 'token-readers.json'),
        JSON.stringify({ components: { button: ['--cinder-color'] } }),
      );
      expect(await buildCinderTokenReaders(core, new Map([[family, staged]]))).toEqual({
        components: { button: ['--cinder-color'] },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('orders the declared results and rejects missing, duplicate and undeclared IDs', () => {
    const first = { ids: ['z'], readers: { components: { z: ['--cinder-color'] } } };
    const second = { ids: ['a'], readers: { components: { a: [] } } };
    expect(joinTokenReaders([first, second]).components).toEqual({ a: [], z: ['--cinder-color'] });
    expect(() => joinTokenReaders([first, first])).toThrow('Duplicate component id: z');
    expect(() => joinTokenReaders([{ ids: ['a'], readers: { components: {} } }])).toThrow(
      'Missing token readers: a',
    );
    expect(() => joinTokenReaders([{ ids: [], readers: { components: { a: [] } } }])).toThrow(
      'Undeclared token readers: a',
    );
  });
});

const CINDER_ROOT = join(import.meta.dir, '../../../../components/core');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A component package of `files` (paths from its root), with foundation's partials beside it. */
function packageOf(files: Record<string, string>): {
  root: string;
  partials: string;
  families: string;
} {
  const base = mkdtempSync(join(tmpdir(), 'cinder-token-readers-'));
  roots.push(base);
  const root = join(base, 'package');
  const partials = join(base, 'styles', 'components');
  mkdirSync(partials, { recursive: true });
  // A package declares its components; no generator finds one by reading a directory.
  const declared = Object.keys(files)
    .map((path) => /^src\/components\/([^/]+)\/\1\.svelte$/.exec(path)?.[1])
    .filter((name): name is string => name !== undefined && !name.startsWith('_'));
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ components: declared }));
  for (const [path, text] of Object.entries(files)) {
    // `partials/_x.css` is foundation's `styles/components/_x.css`; `styles/x.css` is its own.
    const target = path.startsWith('partials/')
      ? join(partials, path.slice('partials/'.length))
      : path.startsWith('styles/') || path.startsWith('families/')
        ? join(base, path)
        : join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return { root, partials, families: join(base, 'families') };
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

  test('follows an @import of a family workspace stylesheet by its package name', async () => {
    const { root, partials, families } = packageOf({
      ...component('input', {
        'src/components/input/input.css': `@import '@lostgradient/form-field/components/form-field/form-field.css';
          .input { color: var(--cinder-text-default); }`,
      }),
      'families/form-field/src/components/form-field/form-field.css':
        '.form-field { gap: var(--cinder-space-2); }',
    });
    const { components } = await buildTokenReaders(root, partials, families);
    expect(components['input']).toEqual(['--cinder-space-2', '--cinder-text-default']);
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

  test('finds a shared class by the selector that defines it, not by a file named for it', async () => {
    const { root, partials } = packageOf({
      ...component('gate', {
        'src/components/gate/gate.svelte':
          '<dt class="cinder-_label-text"></dt><dd class="cinder-_value-text"></dd>',
      }),
      // One partial defines two classes, and neither is named for the file.
      'partials/_label-value.css': `.cinder-_label-text { font-weight: var(--cinder-font-semibold); }
        .cinder-_value-text { color: var(--cinder-text-muted); }`,
    });
    const { components } = await buildTokenReaders(root, partials);
    expect(components['gate']).toEqual(['--cinder-font-semibold', '--cinder-text-muted']);
  });

  test('takes from a shared class outside the partials only the rules that name it', async () => {
    const { root, partials } = packageOf({
      ...component('title', {
        'src/components/title/title.svelte': '<span class="cinder-_truncate"></span>',
      }),
      'styles/utilities.css': `.cinder-_truncate { color: var(--cinder-text-muted); }
        .other { color: var(--cinder-text-default); }`,
    });
    const { components } = await buildTokenReaders(root, partials);
    expect(components['title']).toEqual(['--cinder-text-muted']);
  });

  test('follows a class with a template hole to every class with that prefix', async () => {
    const { root, partials } = packageOf({
      ...component('scroller', {
        'src/components/scroller/scroller.svelte': '<div class="cinder-_fade-inline-{edge}"></div>',
      }),
      'partials/_fade.css': `.cinder-_fade-inline-start { color: var(--cinder-text-muted); }
        .cinder-_fade-inline-end { color: var(--cinder-text-subtle); }`,
    });
    const { components } = await buildTokenReaders(root, partials);
    expect(components['scroller']).toEqual(['--cinder-text-muted', '--cinder-text-subtle']);
  });

  test('fails, naming the class and the component, when a shared class resolves to no stylesheet', async () => {
    const { root, partials } = packageOf({
      ...component('orphan', {
        'src/components/orphan/orphan.svelte': '<div class="cinder-_nowhere"></div>',
      }),
      'partials/_nowhere-else.css': '.cinder-_somewhere { color: var(--cinder-text-muted); }',
    });
    const message = String(await rejectionOf(buildTokenReaders(root, partials)));
    expect(message).toContain('cinder-_nowhere');
    expect(message).toContain('"orphan"');
  });

  test('accepts a shared-looking class the component defines itself', async () => {
    const { root, partials } = packageOf(
      component('own', {
        'src/components/own/own.svelte': '<div class="cinder-_mine"></div>',
        'src/components/own/own.css': '.cinder-_mine { color: var(--cinder-text-default); }',
      }),
    );
    const { components } = await buildTokenReaders(root, partials);
    expect(components['own']).toEqual(['--cinder-text-default']);
  });

  test('lists a component that reads nothing, so a missing entry means a missing component', async () => {
    const { root, partials } = packageOf(component('bare'));
    const { components } = await buildTokenReaders(root, partials);
    expect(components).toEqual({ bare: [] });
  });
});

describe('the token readers of Cinder', () => {
  test('carry --cinder-control-background-disabled to every field component, shared partial included', async () => {
    const { components } = await buildCinderTokenReaders(CINDER_ROOT);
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

  test('reach CapabilityGate through _label-value.css, whose classes are named for no file', async () => {
    const { components } = await buildCinderTokenReaders(CINDER_ROOT);
    expect(components['capability-gate']).toEqual(
      expect.arrayContaining(['--cinder-font-semibold', '--cinder-text-muted']),
    );
    const readBy = (token: string) =>
      Object.entries(components)
        .filter(([, tokens]) => tokens.includes(token))
        .map(([id]) => id);
    expect(readBy('--cinder-font-semibold')).toContain('capability-gate');
    expect(readBy('--cinder-text-muted')).toContain('capability-gate');
  });

  test('resolve every shared class a Cinder component names, or the build fails', async () => {
    // buildTokenReaders throws for a cinder-_* class no foundation stylesheet defines.
    const { components } = await buildCinderTokenReaders(CINDER_ROOT);
    expect(Object.keys(components).length).toBeGreaterThan(200);
  });

  test('reach MarkdownField only through the shared input frame', async () => {
    const { components } = await buildCinderTokenReaders(CINDER_ROOT);
    // MarkdownField's own stylesheet never names the token: `_input-frame.css` brings it.
    const own = await Bun.file(
      join(CINDER_ROOT, '../markdown-view/src/components/markdown-field/markdown-field.css'),
    ).text();
    expect(own).not.toContain('--cinder-control-background-disabled');
    expect(components['markdown-field']).toContain('--cinder-control-background-disabled');
  });
});
