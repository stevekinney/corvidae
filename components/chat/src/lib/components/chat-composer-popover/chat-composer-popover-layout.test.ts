import { describe, expect, test } from 'bun:test';

describe('chat composer popover width', () => {
  test('keeps three rem clear of the viewport so the list never overhangs its composer on a phone', async () => {
    const stylesheet = await Bun.file(
      new URL('./chat-composer-popover.css', import.meta.url),
    ).text();
    const rule =
      /\.cinder-command-menu\.chat-composer-popover \{[^}]*\}/.exec(stylesheet)?.[0] ?? '';
    expect(rule).toContain('min-inline-size: min(20rem, calc(100vw - var(--cinder-space-12)))');
    expect(rule).toContain('max-inline-size: min(36rem, calc(100vw - var(--cinder-space-12)))');
  });
});
