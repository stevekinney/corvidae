import { expect, test } from 'bun:test';

import { isGuardedFixture } from './check-browser-fixture-token-literals.ts';

test('keeps moved fixtures in the guard without expanding the pre-existing pilot scope', () => {
  const owners = { 'chat-card': 'chat' };
  expect(isGuardedFixture('components/chat/browser/fixtures/chat-card.svelte', owners)).toBe(true);
  expect(isGuardedFixture('components/chat/browser/fixtures/chat-card/part.svelte', owners)).toBe(
    true,
  );
  expect(isGuardedFixture('components/chat/browser/fixtures/chat.svelte', owners)).toBe(false);
  expect(isGuardedFixture('components/button/browser/fixtures/button.svelte', owners)).toBe(true);
  expect(isGuardedFixture('components/chat/browser/fixtures/toString.svelte', owners)).toBe(false);
});
