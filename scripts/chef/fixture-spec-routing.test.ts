import { expect, test } from 'bun:test';

import { routeFixtureSpecs } from './fixture-spec-routing.ts';

test('routes independent pilots separately from moved specs and other packages', () => {
  const moved = 'components/chat/browser/tests/phone-run.playwright.ts';
  const terminal = 'components/terminal/browser/tests/terminal-input.playwright.ts';
  const button = 'components/button/browser/tests/button-current.playwright.ts';
  expect(routeFixtureSpecs([moved, terminal, button], new Set([moved, button]))).toEqual({
    aggregate: [moved, button],
    chat: [],
    editor: [],
    terminal: [terminal],
  });
});
