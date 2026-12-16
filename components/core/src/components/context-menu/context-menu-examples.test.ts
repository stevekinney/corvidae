import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(new URL(`./examples/${name}.example.svelte`, import.meta.url)).text();

describe('ContextMenu examples', () => {
  test('the basic example right-clicks a visible, focusable region rather than a ghost button', async () => {
    const source = await read('basic');
    expect(source).not.toContain('<Button');
    expect(source).toContain('tabindex="0"');
    expect(source).toContain('dashed');
  });
});
