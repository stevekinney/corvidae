import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { pilotTestIgnore } from './playwright-configuration.ts';

test('pilot selection leaves independently owned cases and excludes moved cases and sweeps', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const ignored = pilotTestIgnore(resolve(root, 'components/chat/browser'), root);
  expect(ignored).toContain('**/a11y-regressions-a2ui-surface.playwright.ts');
  expect(ignored).toContain('**/components-sweep.playwright.ts');
  expect(ignored).not.toContain('**/chat-composer.playwright.ts');
});
