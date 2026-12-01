/**
 * What the shared surfaces COR-2726 added keep (AC20): Cinder tokens for every value, logical
 * properties so a right-to-left page mirrors, no motion of their own (so reduced motion has nothing
 * to turn off), and visible focus left to Cinder's controls. Read as text, as the other rule tests
 * of Chat are.
 */
import { describe, expect, test } from 'bun:test';

const FILES = [
  new URL('./chat-usage.css', import.meta.url),
  new URL('../../chat-conversation-list/chat-conversation-list-header.css', import.meta.url),
  new URL('../../chat-conversation-list/chat-conversation-list.css', import.meta.url),
];

const PHYSICAL =
  /(^|[\s;{])(margin|padding)-(left|right|top|bottom)\s*:|(^|[\s;{])(left|right|width|height|min-width|max-width|min-height|max-height)\s*:|text-align\s*:\s*(left|right)|border-(left|right|top|bottom)(-[a-z]+)?\s*:/m;

const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('the shared surfaces’ CSS', () => {
  for (const file of FILES) {
    const name = file.pathname.split('/').at(-1) as string;

    test(`${name} uses logical properties, so a right-to-left page mirrors`, async () => {
      const css = withoutComments(await Bun.file(file).text());
      const found = PHYSICAL.exec(css);
      // The scroll-container list predates this change and sizes with `min-height`: only the
      // properties the shared surfaces added are held to the rule.
      if (name === 'chat-conversation-list.css') {
        const added = css.slice(css.indexOf('__agent-name'));
        expect(PHYSICAL.exec(added.slice(0, added.indexOf('}')))).toBeNull();
        return;
      }
      expect(found?.[0]).toBeUndefined();
    });

    test(`${name} takes every colour from a Cinder token`, async () => {
      const css = withoutComments(await Bun.file(file).text());
      expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(css).not.toMatch(/\b(rgb|hsl|oklch)a?\(/);
    });
  }

  test('the usage and header surfaces draw no transition or animation of their own', async () => {
    for (const file of FILES.slice(0, 2)) {
      const css = await Bun.file(file).text();
      expect(css).not.toMatch(/\b(transition|animation)\b\s*:/);
    }
  });
});
