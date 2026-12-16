import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(new URL(`./examples/${name}.example.svelte`, import.meta.url)).text();

describe('Popover examples', () => {
  test('the transformed-ancestor example stays inside a narrow page and triggers with a Button', async () => {
    const source = await read('transformed-ancestor');
    expect(source).toContain('width: min(28rem, 100%)');
    expect(source).toContain('padding-inline-end');
    expect(source).toContain('<Button');
    expect(source).not.toContain('<button');
  });
});
