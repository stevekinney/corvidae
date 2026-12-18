/**
 * Loupe audit round two, 2026-12-16: an unread badge read the same in dark as the row beside it.
 * The cascade cannot be evaluated here, so this reads the stylesheet and asserts the declaration.
 *
 * Catches: the conversation list's unread badge going back to a hand-picked near-surface fill.
 * Review on 2027-03-15: remove the pin if the badge has since moved to a shared component.
 */
import { describe, expect, test } from 'bun:test';

describe('the unread badge of a conversation list', () => {
  test('takes the shared soft accent pair', async () => {
    const source = await Bun.file(new URL('./chat-conversation-list.css', import.meta.url)).text();
    const start = source.indexOf('.cinder-chat-conversation-list__badge {');
    expect(start, 'the badge rule is in the stylesheet').toBeGreaterThan(-1);
    const open = source.indexOf('{', start);
    const badge = source.slice(open + 1, source.indexOf('}', open));
    expect(badge).toContain('background: var(--cinder-accent-soft-background)');
    expect(badge).toContain('color: var(--cinder-accent-soft-text)');
  });
});
