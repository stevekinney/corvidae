/**
 * The composer-send screen the fixture sweep captures: an empty composer above one holding a draft.
 * The draft is put in place on mount, so a host that writes it where the composer no longer reads
 * (the textarea the rich text composer replaced) leaves both composers empty and the screen wrong.
 */
/// <reference lib="dom" />
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any @testing-library/svelte import.
setupHappyDom();

class TestResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
class TestIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
const originalResizeObserver = globalThis.ResizeObserver;
const originalIntersectionObserver = globalThis.IntersectionObserver;
globalThis.ResizeObserver = TestResizeObserver;
globalThis.IntersectionObserver =
  TestIntersectionObserver as unknown as typeof IntersectionObserver;

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.IntersectionObserver = originalIntersectionObserver;
});

const { render, cleanup } = await import('@testing-library/svelte');
const { composerText } = await import('./input/rich-composer-test-support.ts');
const { default: ChatComposerFixture } = await import('./chat-composer.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

test('the drafts fixture shows an empty composer above one holding its draft', async () => {
  const warnings = spyOn(console, 'warn');
  const { getByTestId } = render(ChatComposerFixture, { props: { drafts: true } });

  expect(await composerText(getByTestId('composer-draft'))).toBe('Summarize the plan');
  expect(await composerText(getByTestId('composer-empty'))).toBe('');
  expect(warnings.mock.calls.flat().join(' ')).not.toContain('flush_sync_ignored');
  warnings.mockRestore();
});
