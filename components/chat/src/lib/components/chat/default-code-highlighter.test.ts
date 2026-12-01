import { describe, expect, test } from 'bun:test';

import { defaultCodeHighlighter } from '#default-code-highlighter';
import { defaultCodeHighlighter as explicitCodeHighlighter } from './explicit-code-highlighter.ts';

describe('the default code highlighter', () => {
  test('highlights a language no curated list names, with Shiki’s complete registry', async () => {
    const html = await defaultCodeHighlighter?.('main = putStrLn "<hello>"', 'haskell');

    expect(html).toContain('<pre class="shiki');
    expect(html).toContain('<span style=');
    expect(html).not.toContain('<hello>');
  });

  test('is the highlighter Chat falls back to unless a build names its own', () => {
    expect(typeof defaultCodeHighlighter).toBe('function');
  });

  test('is absent under the explicit-highlighter build condition, which names none', () => {
    expect(explicitCodeHighlighter).toBeUndefined();
  });
});
