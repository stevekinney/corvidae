/// <reference lib="dom" />
/**
 * Where a wrapping CodeBlock may break (COR-2548). A browser offers no break after a slash or a
 * colon, so a URL wider than the line was cut wherever the line ended (`…/bureau/m` and `cp`). A
 * wrapping block puts a `<wbr>` after each slash, dot, colon and hyphen that ends a part, in plain
 * code and in highlighted code, and adds no character to what is shown and copied.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import type { Highlighter } from '@lostgradient/foundation/utilities/highlighter.ts';
import { setupHappyDom } from '@lostgradient/testing';
import typescript from '@shikijs/langs/typescript';
import nightOwl from '@shikijs/themes/night-owl';
import { createHighlighterCoreSync } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

import { splitWords } from './code-block-lines.ts';

/** Every piece of `text` a wrapping block may break between, whitespace runs as pieces of their own. */
const breakPoints = (text: string): string[] => splitWords(text).flatMap((run) => run.pieces);

setupHappyDom();

const { cleanup, render, waitFor } = await import('@testing-library/svelte');
const { default: CodeBlock } = await import('./code-block.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const nightOwlHighlighter = createHighlighterCoreSync({
  themes: [nightOwl],
  langs: [typescript],
  engine: createJavaScriptRegexEngine(),
});

describe('quotes in a wrapping block of real Night Owl tokens', () => {
  const boxesOf = async (code: string): Promise<string[]> => {
    const highlightedHtml = nightOwlHighlighter.codeToHtml(code, {
      lang: 'typescript',
      theme: 'night-owl',
      tokenizeTimeLimit: 0,
    });
    const { container } = render(CodeBlock, { code, wrap: true, highlightedHtml });
    await waitFor(() => expect(container.querySelector('.cinder-code-block__word')).not.toBeNull());
    expect(container.querySelector('pre')?.textContent).toBe(code);
    return [...container.querySelectorAll('.cinder-code-block__word')].map(
      (box) => box.textContent ?? '',
    );
  };

  test('keeps each opening quote with its string', async () => {
    for (const quote of ["'", '"', '`']) {
      const boxes = await boxesOf(
        `const a = { theme: ${quote}night-owl${quote}, at: f(${quote}en-GB${quote}) };`,
      );

      expect(boxes, quote).toContain(`${quote}night-owl${quote},`);
      expect(boxes.join('|'), quote).toContain(`${quote}en-GB${quote}`);
      expect(
        boxes.filter((box) => /[\s([{=:,]["'`]+$/.test(box)),
        quote,
      ).toEqual([]);
    }
  });

  test('keeps a closing quote with its word, and leaves a break after the punctuation', async () => {
    const boxes = await boxesOf('const a = [{ type: "a-b" } ];');

    // The box ends at the closing quote: what follows the space can start a row of its own.
    expect(boxes[0]).toBe('"a-b"');
  });
});

const ENDPOINT = 'http://127.0.0.1:7405/bureau/mcp';

/** A Shiki-shaped highlighter: one `<span class="line">` per line, each token its own span. */
const shikiShaped: Highlighter = (code) =>
  `<pre class="shiki"><code>${code
    .split('\n')
    .map(
      (line) =>
        `<span class="line">${line
          .split(/(?<= )/)
          .map((token) => `<span style="color:#032f62">${token.replaceAll('<', '&lt;')}</span>`)
          .join('')}</span>`,
    )
    .join('\n')}</code></pre>`;

describe('breakPoints', () => {
  test('cuts a URL after its runs of punctuation, and joins back to the URL', () => {
    expect(breakPoints(ENDPOINT)).toEqual([
      'http://',
      '127.',
      '0.',
      '0.',
      '1:',
      '7405/',
      'bureau/',
      'mcp',
    ]);
    expect(breakPoints(ENDPOINT).join('')).toBe(ENDPOINT);
  });

  test('never cuts inside a word, whatever the text is', () => {
    for (const text of ['bureau', 'interborough', '7405', 'mcpServers', 'a']) {
      expect(breakPoints(text)).toEqual([text]);
    }
  });

  test('keeps a leading dot, an ellipsis, a minus sign and a flag with what follows', () => {
    expect(breakPoints('/.well-known/agent-card.json')).toEqual([
      '/.well-',
      'known/',
      'agent-',
      'card.',
      'json',
    ]);
    expect(breakPoints('wait...')).toEqual(['wait...']);
    expect(breakPoints('x -1 --notify')).toEqual(['x', ' ', '-1', ' ', '--notify']);
  });

  test('breaks after a quote only where it closes a word', () => {
    expect(breakPoints('"url": "http://a/b"')).toEqual(['"url":', ' ', '"http://', 'a/', 'b"']);
  });

  test('adds and drops no character, for any text', () => {
    for (const text of [
      '"url": "http://127.0.0.1:7405/bureau/mcp",',
      'claude mcp add --transport http interborough http://x.test/a-b/c',
      '  ../a//b::c--d..e  ',
      'tab\tand.dot ./ and /',
    ]) {
      expect(breakPoints(text).join('')).toBe(text);
    }
  });
});

describe('splitWords', () => {
  test('boxes a word that has places to break and leaves the rest, joining back to the text', () => {
    // A dot that ends a word is no place to break: nothing follows it to move to the next row.
    const text = `claude  mcp add ${ENDPOINT}\tdone.`;
    const runs = splitWords(text);
    expect(runs.map((run) => run.text).join('')).toBe(text);
    expect(runs.filter((run) => run.pieces.length > 1).map((run) => run.text)).toEqual([ENDPOINT]);
    // Whitespace is a run of its own and never a place inside a word.
    expect(runs.filter((run) => /^\s+$/.test(run.text)).map((run) => run.text)).toEqual([
      '  ',
      ' ',
      ' ',
      '\t',
    ]);
  });
});

describe('CodeBlock — break opportunities in a wrapping block', () => {
  const command = `claude mcp add --transport http interborough ${ENDPOINT}`;

  test('plain code gets a <wbr> after each part of the URL and keeps its text', () => {
    const { container } = render(CodeBlock, { code: command, wrap: true });
    const code = container.querySelector('pre code');
    expect(code?.textContent).toBe(command);
    expect(code?.querySelectorAll('wbr')).toHaveLength(breakPoints(ENDPOINT).length - 1);
    // A flag is one box, with no break opportunity inside it.
    expect(code?.querySelector('.cinder-code-block__flag wbr')).toBeNull();
    expect(code?.querySelector('.cinder-code-block__flag')?.textContent).toBe('--transport');
    // The URL is one box that moves to the next row whole when it fits one; the other words, which
    // have nowhere to break, are plain text.
    const words = [...(code?.querySelectorAll('.cinder-code-block__word') ?? [])];
    expect(words.map((word) => word.textContent)).toEqual([ENDPOINT]);
    expect(words[0]?.querySelectorAll('wbr')).toHaveLength(breakPoints(ENDPOINT).length - 1);
  });

  test('plain code that does not wrap has no break opportunity', () => {
    const { container } = render(CodeBlock, { code: command });
    expect(container.querySelector('wbr')).toBeNull();
  });

  test('a streaming wrapping block keeps its caret last and its text as written', () => {
    const { container } = render(CodeBlock, { code: command, wrap: true, streaming: true });
    const code = container.querySelector('pre code');
    expect(code?.textContent).toBe(command);
    expect(code?.lastElementChild?.className).toContain('cinder-code-block__caret');
  });

  test('highlighted code gets a <wbr> in each token, and its text is unchanged', async () => {
    const code = `{\n  "url": "${ENDPOINT}"\n}`;
    const { container } = render(CodeBlock, {
      code,
      language: 'json',
      wrap: true,
      highlighter: shikiShaped,
    });
    await waitFor(() =>
      expect(container.querySelector('.cinder-code-block__highlighted')).not.toBeNull(),
    );
    await waitFor(() =>
      expect(container.querySelector('.cinder-code-block__highlighted wbr')).not.toBeNull(),
    );
    const highlighted = container.querySelector('.cinder-code-block__highlighted');
    expect(highlighted?.querySelectorAll('wbr')).toHaveLength(breakPoints(ENDPOINT).length - 1);
    expect(highlighted?.textContent).toBe(code);
    // The token holding the URL still holds the whole URL, with the break opportunities inside it.
    const token = [...(highlighted?.querySelectorAll('span[style^="color"]') ?? [])].find(
      (candidate) => candidate.textContent?.includes('bureau'),
    );
    expect(token?.textContent).toBe(`"${ENDPOINT}"`);
    expect(token?.querySelector('.cinder-code-block__word')?.textContent).toBe(`"${ENDPOINT}"`);
  });

  // A URL wider than the row fills its box, so a comma left in a token of its own after the box
  // could only start the next row, alone (Loupe UI-279 on the Tools tab's JSON schema).
  test('punctuation in the token after a URL joins its box, and leaves again when wrapping stops', async () => {
    const code = `{\n  "url": "${ENDPOINT}",\n  "next": "b"\n}`;
    const punctuationApart = (source: string): string =>
      `<pre class="shiki"><code>${source
        .split('\n')
        .map(
          (line) =>
            `<span class="line">${line
              .split(/(?<= )|(?=,)/)
              .map(
                (token) =>
                  `<span style="color:${token === ',' ? '#24292e' : '#032f62'}">${token}</span>`,
              )
              .join('')}</span>`,
        )
        .join('\n')}</code></pre>`;
    const view = render(CodeBlock, {
      code,
      language: 'json',
      wrap: true,
      highlighter: punctuationApart,
    });
    await waitFor(() =>
      expect(view.container.querySelector('.cinder-code-block__highlighted wbr')).not.toBeNull(),
    );
    const highlighted = view.container.querySelector('.cinder-code-block__highlighted');
    const box = highlighted?.querySelector('.cinder-code-block__word');
    expect(box?.textContent).toBe(`"${ENDPOINT}",`);
    // The comma keeps its own token, and so its colour, inside the box.
    expect(box?.querySelector('span[style="color:#24292e"]')?.textContent).toBe(',');
    expect(highlighted?.textContent).toBe(code);

    await view.rerender({ code, language: 'json', wrap: false, highlighter: punctuationApart });
    await waitFor(() => expect(view.container.querySelectorAll('wbr').length).toBe(0));
    const original = document.createElement('div');
    original.innerHTML = punctuationApart(code);
    expect(view.container.querySelector('.cinder-code-block__highlighted code')?.innerHTML).toBe(
      original.querySelector('code')?.innerHTML,
    );
  });

  // `"…from." },` on a phone put `},` on a row of its own (Loupe UI-279 on the workflow Code tab).
  test('a bracket that closes a line after a space stays with the word before it', async () => {
    const code = '{\n  "branch": { "text": "to release from." },\n  "next": 1\n}';
    const boxesOf = (root: Element) =>
      [...root.querySelectorAll('.cinder-code-block__word')].map((box) => box.textContent);

    const plain = render(CodeBlock, { code, wrap: true });
    expect(boxesOf(plain.container)).toEqual(['from." },']);
    // Plain wrapping code draws each line as a block of its own, with no newline between them.
    expect(plain.container.querySelector('pre code')?.textContent).toBe(code.replaceAll('\n', ''));
    cleanup();

    const tokens = (source: string): string =>
      `<pre class="shiki"><code>${source
        .split('\n')
        .map(
          (line) =>
            `<span class="line">${line
              .split(/(?<=")(?= \})|(?=,$)/)
              .map((token) => `<span style="color:#032f62">${token}</span>`)
              .join('')}</span>`,
        )
        .join('\n')}</code></pre>`;
    const view = render(CodeBlock, { code, language: 'json', wrap: true, highlighter: tokens });
    await waitFor(() =>
      expect(view.container.querySelector('.cinder-code-block__highlighted code')).not.toBeNull(),
    );
    const highlighted = view.container.querySelector('.cinder-code-block__highlighted code');
    await waitFor(() => expect(boxesOf(view.container)).toEqual(['from." },']));
    expect(highlighted?.textContent).toBe(code);

    await view.rerender({ code, language: 'json', wrap: false, highlighter: tokens });
    await waitFor(() => expect(boxesOf(view.container)).toEqual([]));
    const original = document.createElement('div');
    original.innerHTML = tokens(code);
    expect(view.container.querySelector('.cinder-code-block__highlighted code')?.innerHTML).toBe(
      original.querySelector('code')?.innerHTML,
    );
  });

  test('every bracket that closes a line stays with its last word, and one before more code does not', () => {
    const code = '{ "a": { "text": "was made." } },\n{ "b": { "text": "kept" } , "c": 1 }';
    const { container } = render(CodeBlock, { code, wrap: true });
    expect(
      [...container.querySelectorAll('.cinder-code-block__word')].map((box) => box.textContent),
    ).toEqual(['made." } },', '1 }']);
    expect(container.querySelector('pre code')?.textContent).toBe(code.replaceAll('\n', ''));
  });

  test('highlighted code of a block that does not wrap has no break opportunity', async () => {
    const { container } = render(CodeBlock, {
      code: ENDPOINT,
      language: 'json',
      highlighter: shikiShaped,
    });
    await waitFor(() =>
      expect(container.querySelector('.cinder-code-block__highlighted')).not.toBeNull(),
    );
    expect(container.querySelector('wbr')).toBeNull();
  });

  test('a note under a line keeps its words whole', async () => {
    const { container } = render(CodeBlock, {
      code: 'a/b/c',
      wrap: true,
      annotations: [{ line: 1, message: 'See https://example.test/a/b for this.', tone: 'info' }],
    });
    expect(container.querySelector('small wbr')).toBeNull();
  });
});
