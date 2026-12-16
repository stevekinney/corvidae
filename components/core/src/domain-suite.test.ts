import { describe, expect, test } from 'bun:test';

describe('domain-suite public components', () => {
  // The specifier is written at the `import()` itself, where the package extraction rewrites it
  // when the component moves to a family workspace (COR-2088).
  test('surface imports as a Svelte component', async () => {
    const module = (await import('@lostgradient/surface/components/surface/index.ts')) as {
      default?: unknown;
    };

    expect(typeof module.default).toBe('function');
  });
});
