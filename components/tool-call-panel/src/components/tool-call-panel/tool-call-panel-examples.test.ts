import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(
    new URL(
      `../../../../examples/src/components/tool-call-panel/examples/${name}.example.svelte`,
      import.meta.url,
    ),
  ).text();

describe('ToolCallPanel examples', () => {
  test('the docked failed example aligns to the start like the other panels, not the end', async () => {
    expect(await read('failed-docked')).not.toContain('justify-content: flex-end');
  });
});
