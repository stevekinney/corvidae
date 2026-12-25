import { expect, test } from 'bun:test';

import { ownSuiteOf } from './own-suite-specs.ts';

test('gives Chat, Editor, Terminal and Credentials specs to their own suites', () => {
  expect(ownSuiteOf('components/chat/browser/tests/chat-composer.playwright.ts')).toBe('chat');
  expect(ownSuiteOf('/work/components/editor/browser/tests/new.spec.ts')).toBe('editor');
  expect(ownSuiteOf('components/terminal/browser/tests/terminal-vt.playwright.ts')).toBe(
    'terminal',
  );
  expect(ownSuiteOf('packages/credentials/browser/tests/session-cookie.playwright.ts')).toBe(
    'credentials',
  );
});

test('leaves every other spec, and every sweep, to the fixtures shards', () => {
  for (const path of [
    'components/banner/browser/tests/banner-flush-action.playwright.ts',
    'components/chat/browser/tests/components-sweep.playwright.ts',
    'components/chat-window/browser/tests/open.playwright.ts',
    'packages/backchannel-svelte/browser/tests/backchannel-svelte.playwright.ts',
  ]) {
    expect(ownSuiteOf(path)).toBeUndefined();
  }
});
