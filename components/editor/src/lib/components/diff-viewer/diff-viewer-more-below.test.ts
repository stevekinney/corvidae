import { describe, expect, test } from 'bun:test';

/**
 * A diff pane with a fixed height is cut mid-line at rest, and the faded last line alone reads as
 * the end of the diff. The shell cannot be mounted under happy-dom (see `diff-viewer.test.ts`), so
 * these pin the rule in its source: a footer says how many lines are below, from the pane's scroll
 * metrics, and goes away at the end.
 */
const sourceText = await Bun.file(new URL('./diff-viewer.svelte', import.meta.url)).text();
const source = sourceText.replace(/\s+/g, ' ');

describe('the diff pane says how many lines lie below its edge', () => {
  test('counts whole lines from what the pane has left to scroll, and follows the scroll', () => {
    expect(source).toContain(
      'const hiddenBlockSize = node.scrollHeight - node.clientHeight - node.scrollTop;',
    );
    expect(source).toContain('Math.ceil(hiddenBlockSize / lineBlockSize)');
    expect(source).toContain("node.addEventListener('scroll', measure, { passive: true });");
    expect(source).toContain("node.removeEventListener('scroll', measure);");
  });

  test('renders a footer only while lines remain, as a sighted cue beside the labelled region', () => {
    expect(source).toContain('{#if linesBelow > 0}');
    expect(source).toContain('<div class="diff-more-below" aria-hidden="true">');
    expect(source).toContain("{linesBelow} more {linesBelow === 1 ? 'line' : 'lines'} below");
  });
});
