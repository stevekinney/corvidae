import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(new URL(`./examples/${name}.example.svelte`, import.meta.url)).text();

describe('FocusTrap examples', () => {
  test('the basic example names its opener as the restore fallback, because Safari does not focus a clicked button', async () => {
    const source = await read('basic');
    expect(source).toContain('restoreFallback="#focus-trap-opener"');
    expect(source).toContain('id="focus-trap-opener"');
  });
});
