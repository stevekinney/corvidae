import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(new URL(`./examples/${name}.example.svelte`, import.meta.url)).text();

describe('HoverCard examples', () => {
  test('a trigger button has a visible face, and a row of controls wraps instead of scrolling the page', async () => {
    for (const name of ['basic', 'controlled', 'delays', 'instant-reopen', 'arrow-surface-probe']) {
      expect(await read(name), name).not.toContain('variant="ghost"');
    }
    for (const name of ['controlled', 'arrow-surface-probe']) {
      expect(await read(name), name).toContain('flex-wrap: wrap');
    }
  });
});
