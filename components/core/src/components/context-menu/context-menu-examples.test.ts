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

describe('ContextMenu basic example region', () => {
  test('centres its content in the panel and is a labelled group with a context-menu cursor, not a button that does nothing', async () => {
    const source = await read('basic');
    expect(source).toContain('justify-content: center');
    expect(source).toContain('cursor: context-menu');
    expect(source).toContain('role="group"');
    expect(source).not.toContain('role="button"');
  });
});
