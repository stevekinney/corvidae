import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { buildCinderTokenReaders } from './token-readers.ts';

const CINDER_ROOT = join(import.meta.dir, '../../../../components/core');
let scan: ReturnType<typeof buildCinderTokenReaders> | undefined;
const scanReaders = () => (scan ??= buildCinderTokenReaders(CINDER_ROOT));

describe('the token readers of Cinder', () => {
  test('carry --cinder-control-background-disabled to every field component, shared partial included', async () => {
    const { components } = await scanReaders();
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
    const { components } = await scanReaders();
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
    const { components } = await scanReaders();
    expect(Object.keys(components).length).toBeGreaterThan(200);
  });

  test('reach MarkdownField only through the shared input frame', async () => {
    const { components } = await scanReaders();
    // MarkdownField's own stylesheet never names the token: `_input-frame.css` brings it.
    const own = await Bun.file(
      join(CINDER_ROOT, '../markdown-view/src/components/markdown-field/markdown-field.css'),
    ).text();
    expect(own).not.toContain('--cinder-control-background-disabled');
    expect(components['markdown-field']).toContain('--cinder-control-background-disabled');
  });
});
