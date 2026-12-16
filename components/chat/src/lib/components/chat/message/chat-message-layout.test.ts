import { describe, expect, test } from 'bun:test';

const source = await Bun.file(new URL('./chat-message.svelte', import.meta.url)).text();

describe('chat message layout', () => {
  test('a user bubble hugs its text instead of stretching to the widest sibling', () => {
    const rule = /\.chat-message-wrapper\[data-role='user'\] \.chat-message \{[^}]*\}/.exec(
      source,
    )?.[0];
    // The wrapper is a column, so without this a wide error banner under the bubble made the
    // bubble as wide as the banner, with its text left-aligned inside.
    expect(rule).toContain('align-self: flex-end');
    expect(rule).toContain('max-inline-size: 100%');
  });
});
