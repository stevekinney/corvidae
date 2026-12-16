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

  test('an assistant card hugs its text up to the message cap instead of being cap-wide', () => {
    const rule = /\.chat-message-wrapper\[data-role='assistant'\] \.chat-message \{[^}]*\}/.exec(
      source,
    )?.[0];
    // The prose inside is capped at its own measure, so a cap-wide card left a dead strip.
    expect(rule).toContain('inline-size: fit-content');
    expect(rule).toMatch(/max-inline-size: min\(\s*100%,\s*var\(--cinder-chat-message-max-width/);
    // The prose measure caps the card itself, so no strip is left inside it.
    expect(rule).toContain('var(--cinder-content-width-prose, 65ch)');
  });
});
