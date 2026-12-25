import { expect, test } from 'bun:test';

import { routeFixtureSpecs } from './fixture-spec-routing.ts';

test('routes a spec to the configuration that runs its path', () => {
  const chat = 'components/chat/browser/tests/phone-run.playwright.ts';
  const sweep = 'components/chat/browser/tests/components-sweep.playwright.ts';
  const terminal = 'components/terminal/browser/tests/terminal-input.playwright.ts';
  const banner = 'components/banner/browser/tests/banner-flush-action.playwright.ts';
  expect(routeFixtureSpecs([chat, sweep, terminal, banner])).toEqual({
    aggregate: [sweep, banner],
    chat: [chat],
    editor: [],
    terminal: [terminal],
  });
});

test('refuses and names a spec that no targeted run covers', () => {
  const banner = 'components/banner/browser/tests/banner-flush-action.playwright.ts';
  const credentials = 'packages/credentials/browser/tests/session-cookie.playwright.ts';
  const interborough = 'applications/interborough/tests/e2e/models.spec.ts';
  expect(() => routeFixtureSpecs([banner, credentials, interborough])).toThrow(
    `No targeted browser run covers: ${credentials}, ${interborough}`,
  );
});
