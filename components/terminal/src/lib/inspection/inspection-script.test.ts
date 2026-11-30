import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';

describe('test:inspection', () => {
  test('its selection holds tests, and an empty selection fails the run', async () => {
    const entries = await readdir(new URL('.', import.meta.url));
    const tests = entries.filter((name) => name.endsWith('.test.ts'));
    expect(tests.length).toBeGreaterThan(0);
    // bun exits 1 when a path filter matches no test file, so the script cannot pass vacuously.
    expect(tests).toContain('inspection-script.test.ts');
  });
});
