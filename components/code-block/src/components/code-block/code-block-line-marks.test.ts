/// <reference lib="dom" />
/**
 * The one string transform that marks highlighted lines on the server and in the browser
 * (COR-3470), over what Shiki really draws.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import nightOwl from '@shikijs/themes/night-owl';
import { createHighlighterCoreSync } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

import { markCodeLines, readThemeColors, selectLines } from './code-block-lines.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: CodeBlock } = await import('./code-block.svelte');
const { highlight } = await import('../../test/fixtures/code-block-ssr-fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function marked(code: string, annotations?: Parameters<typeof markCodeLines>[2]): HTMLElement {
  const html = markCodeLines(highlight(code), code, annotations);
  if (html === null) throw new Error('Shiki drew no line elements.');
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
}

const lineTexts = (container: HTMLElement) =>
  [...container.querySelectorAll('.cinder-code-block__line')].map((line) => line.textContent);

describe('markCodeLines over Shiki output', () => {
  test('marks each line, empty ones included, and keeps the nested token spans', () => {
    const container = marked('const a = 1;\n\nconst b = `x ${a}`;');

    expect(lineTexts(container)).toEqual(['const a = 1;', '', 'const b = `x ${a}`;']);
    expect(container.querySelector('.cinder-code-block__line span[style]')).not.toBeNull();
    expect(container.querySelector('span[style].cinder-code-block__line')).toBeNull();
  });

  test('does not mark the empty line Shiki draws after a trailing newline', () => {
    expect(lineTexts(marked('const a = 1;\nconst b = 2;\n'))).toHaveLength(2);
    // A blank last line before that newline is a line.
    expect(lineTexts(marked('const a = 1;\n\n'))).toEqual(['const a = 1;', '']);
  });

  test('counts Windows line endings once', () => {
    expect(lineTexts(marked('const a = 1;\r\n\r\nconst b = 2;'))).toEqual([
      'const a = 1;',
      '',
      'const b = 2;',
    ]);
  });

  test('reads markup characters in the code as text, a closing span included', () => {
    const code = 'const a = "</span><span class=\\"line\\">&amp;";\nconst b = 2;';
    const container = marked(code, [{ line: 1, message: 'Here.' }]);

    expect(lineTexts(container)).toEqual(code.split('\n'));
    const note = container.querySelector('.cinder-code-block__annotation');
    expect(note?.previousElementSibling?.textContent).toBe(code.split('\n')[0]);
  });

  test('writes a message as text and draws an unknown tone as danger', () => {
    const message = '"><img src=x onerror=alert(1)>';
    const tone = 'info" onmouseover="alert(1)' as 'info';
    const container = marked('const a = 1;', [{ line: 1, message, tone }]);

    const note = container.querySelector('small');
    expect(note?.textContent).toBe(message);
    expect(note?.getAttribute('class')).toBe(
      'cinder-code-block__annotation cinder-code-block__annotation--danger',
    );
    expect(container.querySelector('img, [onmouseover]')).toBeNull();
  });

  test('a message holding markup stays text in the browser on both paths', () => {
    const message = '<img src=x onerror=alert(1)>';
    const code = 'const a = 1;';
    const annotations = [{ line: 1, message }];

    for (const props of [
      { language: 'typescript', highlighter: (source: string) => highlight(source) },
      { highlightedHtml: highlight(code) },
    ]) {
      const { container } = render(CodeBlock, { code, annotations, ...props });
      expect(container.querySelector('pre.shiki small')?.textContent).toBe(message);
      expect(container.querySelector('img')).toBeNull();
      cleanup();
    }
  });

  test('marks nothing in markup that leaves a line unclosed, and passes over stray tags', () => {
    for (const broken of [
      '<pre><code><span class="line">a',
      '<pre><code><span class="line">a</code></pre>',
      '<pre><code><span class="line"><span>a</code></pre>',
    ]) {
      expect(markCodeLines(broken, 'a', [])).toBeNull();
    }
    expect(
      markCodeLines('<pre><code></em><!-- <span class="line"> --></code></pre>', 'a', []),
    ).toBeNull();
    expect(markCodeLines('<pre><code><span class="line">a</span></em></code>', 'a', [])).toContain(
      'cinder-code-block__line',
    );
  });

  test('numbers no extra line in any plain language, on either path', async () => {
    const shiki = createHighlighterCoreSync({
      themes: [nightOwl],
      langs: [],
      engine: createJavaScriptRegexEngine(),
    });

    for (const language of ['text', 'txt', 'plain', 'plaintext']) {
      for (const [code, count] of [
        ['npm install\nnpm test\n', 2],
        // A blank line written on purpose keeps its number.
        ['npm install\nnpm test\n\n', 3],
      ] as const) {
        const highlighter = (source: string) =>
          shiki.codeToHtml(source, { lang: language, theme: 'night-owl' });
        const annotations = [{ line: count + 1, message: 'Past the end.' }];
        for (const props of [{ language, highlighter }, { highlightedHtml: highlighter(code) }]) {
          const { container } = render(CodeBlock, {
            code,
            lineNumbers: true,
            annotations,
            ...props,
          });
          const name = `${language}, ${count} lines, ${Object.keys(props).join()}`;
          expect(
            container.querySelectorAll('pre.shiki .cinder-code-block__line'),
            name,
          ).toHaveLength(count);
          expect(container.querySelector('small'), name).toBeNull();
          cleanup();
        }
      }
    }
  });

  test('draws a message that is not a string as plain code draws it', () => {
    const code = 'const a = 1;';
    for (const message of [undefined, null, 5] as unknown as string[]) {
      const annotations = [{ line: 1, message }];
      const notes = [{}, { highlightedHtml: highlight(code) }].map((props) => {
        const { container } = render(CodeBlock, { code, annotations, ...props });
        const text = container.querySelector('.cinder-code-block__annotation')?.textContent?.trim();
        // Each side of the comparison is the path it names.
        expect(container.querySelector('pre span[style]') !== null).toBe(
          'highlightedHtml' in props,
        );
        cleanup();
        return text;
      });
      expect(notes[1], JSON.stringify(message)).toBe(notes[0]);
    }
  });

  test('marks a note inside a highlighted range, on both paths', () => {
    const code = 'const a = 1;\nconst b = 2;\nconst c = 3;';
    const annotations = [
      { line: 1, message: 'Inside.' },
      { line: 2, message: 'After the range.' },
    ];
    for (const props of [{}, { highlightedHtml: highlight(code) }]) {
      const { container } = render(CodeBlock, {
        code,
        annotations,
        highlightedLines: [[1, 2]] as [number, number][],
        ...props,
      });
      const inside = [...container.querySelectorAll('small')].map((note) =>
        note.classList.contains('cinder-code-block__annotation--highlighted'),
      );
      expect(inside).toEqual([true, false]);
      cleanup();
    }
  });

  test('reads an empty highlightedHtml as not given', () => {
    const code = 'const a = 1;';
    const highlighted = render(CodeBlock, {
      code,
      language: 'typescript',
      highlighter: (source: string) => highlight(source),
      highlightedHtml: '',
    });
    expect(highlighted.container.querySelector('pre.shiki')).not.toBeNull();
    cleanup();

    const plain = render(CodeBlock, { code, highlightedHtml: '' });
    expect(plain.container.querySelector('.cinder-code-block__code')?.textContent).toBe(code);
  });

  test('keeps a highlighter line class of its own and finds no lines in bare code', () => {
    const html = '<pre><code><span class="line added">a</span></code></pre>';

    expect(markCodeLines(html, 'a', [])).toBe(
      '<pre><code><span class="line added cinder-code-block__line">a</span></code></pre>',
    );
    expect(markCodeLines('<code class="cinder-json">a</code>', 'a', [])).toBeNull();
  });
});

test('selectLines ignores a range that is not a number or a pair, and does not throw', () => {
  const ignored: unknown[] = [];
  // What a JavaScript caller can pass despite the types.
  const ranges = JSON.parse('[null, {}, [1], "2", 2]') as number[];

  expect([...selectLines(ranges, 3, (range) => ignored.push(range))]).toEqual([2]);
  expect(ignored).toEqual([null, {}, [1], '2']);
});

describe('readThemeColors', () => {
  test('reads the pair a single theme writes inline', () => {
    expect(readThemeColors(highlight('a'))).toEqual({
      background: '#011627',
      text: '#d6deeb',
    });
  });

  test('reads the light and dark pairs a dual theme writes', () => {
    expect(readThemeColors(highlight('a', 'dual'))).toEqual({
      background: 'light-dark(#fff, #24292e)',
      text: 'light-dark(#24292e, #e1e4e8)',
    });
  });

  test('is null when the pre paints no pair', () => {
    expect(readThemeColors('<code class="cinder-json">a</code>')).toBeNull();
    expect(readThemeColors('<pre class="shiki" style="color:#fff"><code></code></pre>')).toBeNull();
  });
});

describe('CodeBlock surface="theme" and highlightedHtml', () => {
  const root = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('.cinder-code-block');

  test('takes the highlighter colors onto the whole block, and only when asked', () => {
    const highlightedHtml = highlight('const a = 1;');
    const themed = root(
      render(CodeBlock, { code: 'const a = 1;', highlightedHtml, surface: 'theme' }).container,
    );
    expect(themed?.classList.contains('cinder-code-block--surface-theme')).toBe(true);
    expect(themed?.style.getPropertyValue('--_cinder-code-block-theme-background')).toBe('#011627');
    expect(themed?.style.getPropertyValue('--_cinder-code-block-theme-text')).toBe('#d6deeb');
    cleanup();

    const unthemed = root(render(CodeBlock, { code: 'const a = 1;', highlightedHtml }).container);
    expect(unthemed?.classList.contains('cinder-code-block--surface-theme')).toBe(false);
    expect(unthemed?.getAttribute('style') ?? '').not.toContain('theme');
  });

  test('keeps the default surface for code that is not highlighted', () => {
    const plain = root(render(CodeBlock, { code: 'a', surface: 'theme' }).container);

    expect(plain?.classList.contains('cinder-code-block--surface-theme')).toBe(false);
  });

  test('draws new highlightedHtml when it changes, and plain code while streaming', async () => {
    const view = render(CodeBlock, { code: 'a', highlightedHtml: highlight('a') });
    expect(view.container.querySelector('pre.shiki')?.textContent).toBe('a');

    await view.rerender({ code: 'b', highlightedHtml: highlight('b') });
    expect(view.container.querySelector('pre.shiki')?.textContent).toBe('b');

    await view.rerender({ code: 'b', highlightedHtml: highlight('b'), streaming: true });
    expect(view.container.querySelector('pre.shiki')).toBeNull();
  });
});
