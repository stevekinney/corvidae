import { expect, test } from 'bun:test';

test('a disabled editor gives its gutter the disabled surface of the frame', async () => {
  const css = await Bun.file(new URL('./json-editor.css', import.meta.url)).text();
  expect(css).toMatch(/--_cinder-json-editor-gutter: var\(--cinder-control-background-disabled\)/);
});
