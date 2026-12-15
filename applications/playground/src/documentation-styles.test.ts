import { describe, expect, test } from 'bun:test';

import { buildPlaygroundStylesheet } from './documentation-styles.ts';

describe('documentation stylesheet', () => {
  test('bundles the shared documentation primitives into one stylesheet', async () => {
    const stylesheet = await buildPlaygroundStylesheet('documentation');

    expect(stylesheet).toContain('.cinder-button');
    expect(stylesheet).toContain('.cinder-table__body');
    expect(stylesheet).toContain('.cinder-accordion-item');
    expect(stylesheet).toContain('.cinder-json-token-key');
    // The sidebar's "Search components" palette.
    expect(stylesheet).toContain('.cinder-command-palette');
    expect(stylesheet).toContain('.cinder-command-item');
    expect(stylesheet).not.toContain('@import');
    // The host serves static CSS compressed. The cache-disabled transfer budget
    // is measured on those response bytes, not the decoded stylesheet size.
    expect(Bun.gzipSync(stylesheet).byteLength).toBeLessThan(100_000);
  });

  test('is not lowered into vendor-prefixed duplicates of its selectors', async () => {
    for (const name of ['documentation', 'landing'] as const) {
      const stylesheet = await buildPlaygroundStylesheet(name);

      expect(stylesheet).not.toContain(':-webkit-any(');
      expect(stylesheet).not.toContain(':-moz-any(');
    }
  });
});

describe('landing stylesheet', () => {
  test('omits documentation-only component families', async () => {
    const stylesheet = await buildPlaygroundStylesheet('landing');

    expect(stylesheet).toContain('.cinder-button');
    expect(stylesheet).toContain('--cinder-code-block');
    expect(stylesheet).toContain('.cinder-color-picker');
    expect(stylesheet).toContain('.cinder-command-palette');
    expect(stylesheet).toContain('.cinder-command-item');
    // A bare `--cinder-table` substring check would false-positive on the
    // unrelated `--cinder-table-of-contents-*` custom properties (global
    // :root tokens present in every stylesheet), which share the "table"
    // prefix but belong to a different component. `.cinder-table__body` is
    // Table's own class selector -- unambiguous, and the same selector the
    // sibling "documentation stylesheet" test above uses to confirm Table
    // styles ARE present there.
    expect(stylesheet).not.toContain('.cinder-table__body');
  });
});
