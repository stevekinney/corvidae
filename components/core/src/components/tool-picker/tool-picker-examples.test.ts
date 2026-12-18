import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(
    new URL(
      `../../../../examples/src/components/tool-picker/examples/${name}.example.svelte`,
      import.meta.url,
    ),
  ).text();

describe('ToolPicker examples', () => {
  test('each example has its own trigger label, and the status line sits a space-2 step under it', async () => {
    const labels = new Set<string>();
    for (const name of ['basic', 'many', 'loading', 'no-match']) {
      const source = await read(name);
      const label = source.match(
        />([^<>{}]*(?:tools|skills|loading|match)[^<>{}]*)<\/Button/i,
      )?.[1];
      expect(label, name).toBeDefined();
      labels.add(label!.trim());
    }
    expect(labels.size).toBe(4);
    for (const name of ['basic', 'many']) {
      expect(await read(name), name).toContain('gap: var(--cinder-space-2)');
    }
  });
});
