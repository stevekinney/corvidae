import { describe, expect, test } from 'bun:test';

import { directResizes, HELPER_FILE, resizeFailures } from './check-direct-viewport-resizes';

// Built by concatenation so this file does not trip the guard it tests.
const DIRECT = ['page', 'setViewportSize'].join('.');

describe('direct viewport resizes', () => {
  test('fails a spec that resizes the page without the helper', () => {
    const spec = [
      "test('fits at 320', async ({ page }) => {",
      `  await ${DIRECT}({ width: 320, height: 900 });`,
      '  const box = await page.locator("main").boundingBox();',
      '});',
    ].join('\n');
    const failures = resizeFailures(
      new Map([['applications/example/tests/fits.spec.ts', spec]]),
      {},
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('applications/example/tests/fits.spec.ts:2');
    expect(failures[0]).toContain('resizeAndSettle');
  });

  test('allows the helper, a call through it, a comment, a unit-test fake and a listed file', () => {
    const through = 'await resizeAndSettle(page, { width: 320, height: 900 });\n';
    const comment = `// ${DIRECT}(size) returns early.\n/* ${DIRECT}(size) */\n`;
    const listed = `await ${DIRECT}({ width: 320, height: 900 });\n`;
    const sources = new Map([
      [HELPER_FILE, `await ${DIRECT}(size);\n`],
      ['tests/through.spec.ts', through + comment],
      ['scripts/fake-page.test.ts', `await ${DIRECT}(size);\n`],
      ['tests/unsettled.spec.ts', listed],
    ]);
    expect(resizeFailures(sources, { 'tests/unsettled.spec.ts': 1 })).toEqual([]);
  });

  test('fails a listed file that grows or shrinks past its count', () => {
    const call = `await ${DIRECT}({ width: 320, height: 900 });\n`;
    const grown = resizeFailures(new Map([['tests/a.spec.ts', call + call]]), {
      'tests/a.spec.ts': 1,
    });
    expect(grown).toHaveLength(1);
    expect(grown[0]).toContain('tests/a.spec.ts:2');
    const shrunk = resizeFailures(new Map([['tests/a.spec.ts', call]]), { 'tests/a.spec.ts': 2 });
    expect(shrunk).toHaveLength(1);
    expect(shrunk[0]).toContain('lower or remove');
  });

  test('reports the line of each call', () => {
    expect(directResizes(`a\n${DIRECT}(x);\nb\n${DIRECT}(y);`)).toEqual([2, 4]);
  });
});
