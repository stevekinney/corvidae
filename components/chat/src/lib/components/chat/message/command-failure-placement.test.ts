/**
 * COR-2725, row "refused command said once": the line that says a command did not go through ends
 * on the same inline edge as the actions it reports on, at every width, and a line that wraps aligns
 * its text to that edge too. On a phone the line used to take the full width and start at the
 * leading edge, 30 to 44px below actions that end at the inline end, so it read as a page notice
 * and not as the result of the press.
 *
 * Chat's scoped styles are not applied in happy-dom, so the rule is read from the component's own
 * source: every declaration of `text-align` on the line, in any block and under any media query, is
 * the logical `end`, which a right-to-left page mirrors. The browser cases in
 * `browser/tests/chat-turn-outcome-anchor.playwright.ts` measure the same thing in a page, at 320,
 * 375, 768 and 1280, and right to left.
 */
import { describe, expect, test } from 'bun:test';

const source = await Bun.file(`${import.meta.dir}/chat-message.svelte`).text();

/** The declarations of every rule block whose selector list names `.chat-turn-command-failure`. */
function blocksOf(selector: string): string[] {
  const blocks: string[] = [];
  const pattern = /([^{}]*)\{([^{}]*)\}/g;
  for (const match of source.matchAll(pattern)) {
    const selectors = match[1] ?? '';
    if (selectors.includes(selector)) blocks.push(match[2] ?? '');
  }
  return blocks;
}

describe('the line a refused command is said in', () => {
  const blocks = blocksOf('.chat-turn-command-failure');
  const alignments = blocks.flatMap((block) =>
    [...block.matchAll(/text-align:\s*([^;]+);/g)].map((match) => (match[1] ?? '').trim()),
  );

  test('is styled in the component', () => {
    expect(blocks.length).toBeGreaterThan(0);
  });

  test('aligns its text to the inline end, at every width and under every media query', () => {
    expect(alignments.length).toBeGreaterThan(0);
    expect(alignments).toEqual(alignments.map(() => 'end'));
  });

  test('names no physical side, so a right-to-left page mirrors it', () => {
    const declarations = blocks.join('\n');
    expect(declarations).not.toMatch(/\b(?:margin|padding)-(?:left|right)\b/);
    expect(declarations).not.toMatch(/text-align:\s*(?:left|right)/);
  });
});
