import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { listSelectedTests } from './design-review-case-check.ts';

// A real Playwright listing is a child process, so this file belongs to the isolated lane.
// 00-showcase.spec.ts adds 1920 to a route's widths only while a capture directory is set, so its
// title in a capture differs from its title in an ordinary run (COR-2934's first hosted attempt
// listed the ordinary title, passed planning, and found no test in the capture).
const applicationDirectory = resolve(import.meta.dir, '..');
const routeTitle = '/agents/new holds believable content at';
const capturedTitleCount = await listSelectedTests(
  applicationDirectory,
  '00-showcase.spec.ts',
  `${routeTitle} 1280, 1920, 768, 375 pixels`,
);
const ordinaryTitleCount = await listSelectedTests(
  applicationDirectory,
  '00-showcase.spec.ts',
  `${routeTitle} 1280, 768, 375 pixels`,
);

describe('listing a case the way the capture names it', () => {
  test('selects the title a capture sees, and none that only an ordinary run names', () => {
    expect(capturedTitleCount).toBe(1);
    expect(ordinaryTitleCount).toBe(0);
  });
});
