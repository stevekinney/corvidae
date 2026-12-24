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
