import { describe, expect, test } from 'bun:test';

const read = (path: string): Promise<string> => Bun.file(new URL(path, import.meta.url)).text();

describe('round 4 layout pins', () => {
  test('a sub-session keeps a reading measure and its label clears the focus ring', async () => {
    const css = await read('./conversation-transcript.css');
    expect(css).toContain('max-inline-size: var(--cinder-content-width-reading);');
    expect(css).toContain(
      'padding: var(--cinder-space-2) var(--cinder-space-3) var(--cinder-space-1);',
    );
  });

  test('every conversation list reserves the ring width, so row text starts at one inset', async () => {
    const css = await read('../chat-conversation-list/chat-conversation-list.css');
    const base = /\n {2}\.cinder-chat-conversation-list \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(base).toContain('padding: var(--cinder-ring-width);');
  });
});
