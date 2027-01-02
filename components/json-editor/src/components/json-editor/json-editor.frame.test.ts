/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: JsonEditor } = await import('./json-editor.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

test('a line the caller marks turns the frame red, wherever in the document it is', () => {
  const value = `{\n${'  "a": 1,\n'.repeat(40)}  "b": 2\n}`;
  const view = render(JsonEditor, {
    id: 'payload',
    label: 'Payload',
    value,
    diagnostics: [{ line: 42, message: 'Unknown property.' }],
  });

  expect(view.container.querySelector('.cinder-json-editor__input--invalid')).not.toBeNull();
});

test('a valid status and the format action stay named while their labels are compact', () => {
  const view = render(JsonEditor, { id: 'payload', label: 'Payload', value: '{"ok":true}' });
  const status = view.getByRole('status');
  expect(status.textContent).toContain('Valid JSON');
  expect(status.querySelector('.cinder-sr-only')?.textContent).toBe('Valid JSON');
  const format = view.getByRole('button', { name: 'Format' });
  expect(format.querySelector('svg')).not.toBeNull();
  expect(format.querySelector('.cinder-sr-only')?.textContent).toBe('Format');
});
