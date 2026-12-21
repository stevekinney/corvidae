import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { checkInterfaceRules } from '~/scripts/check-interface-rules.ts';

const PACKAGE_ROOT = join(import.meta.dir, '..');
const PENDING_RULES = new Set(['app-header-class', 'cinder-selector']);

describe('the interface lint over the source tree', () => {
  let result: ReturnType<typeof checkInterfaceRules>;
  beforeAll(() => {
    result = checkInterfaceRules(PACKAGE_ROOT);
  });
  test('has no unlisted violation and no stale entry', () => {
    const { unlisted, stale } = result;
    expect(
      unlisted.map(({ file, line, rule, subject }) => `${file}:${String(line)} ${rule} ${subject}`),
    ).toEqual([]);
    expect(
      stale.map(({ list, rule, file, subject }) => `${list} ${rule} ${file} ${subject}`),
    ).toEqual([]);
  });

  test('has no copy violation at all: only header and Cinder selectors may wait for a page issue', () => {
    const copy = result.violations.filter(
      (violation) => !PENDING_RULES.has(violation.rule) && violation.rule !== 'uppercase-label',
    );
    expect(copy).toEqual([]);
  });
});
