import { describe, expect, test } from 'bun:test';

const read = (name: string) =>
  Bun.file(
    new URL(
      `../../../../examples/src/components/confirm-dialog/examples/${name}.example.svelte`,
      import.meta.url,
    ),
  ).text();

describe('ConfirmDialog examples', () => {
  test('every example whose dialog is destructive opens from a danger button, and no two share a label', async () => {
    const labels = new Set<string>();
    for (const name of [
      'basic',
      'delete-account',
      'error-action',
      'in-flight-and-failed',
      'options',
      'pending',
    ]) {
      const source = await read(name);
      expect(source, name).toContain('variant="danger"');
      const label = source.match(/<Button\s+label="([^"]+)"/)?.[1];
      expect(label, name).toBeDefined();
      labels.add(label!);
    }
    expect(labels.size).toBe(6);
  });
});
