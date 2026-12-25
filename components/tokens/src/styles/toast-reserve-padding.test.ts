/**
 * COR-3578: `--cinder-toast-reserve-padding` is a length while no toast is open, so a page can add
 * it to a length inside `calc()`. A unitless `0` there is a number, and the browser drops the whole
 * declaration.
 */

import { expect, test } from 'bun:test';
import { join } from 'node:path';

test('the generated default of the toast reserve padding parses as a length', async () => {
  const css = await Bun.file(join(import.meta.dirname, 'tokens-base.css')).text();
  const declarations = [...css.matchAll(/--cinder-toast-reserve-padding:\s*([^;]+);/gu)];

  expect(declarations).toHaveLength(1);
  expect(declarations[0]?.[1]).toMatch(/^\d*\.?\d+(?:px|rem|em)$/u);
});
