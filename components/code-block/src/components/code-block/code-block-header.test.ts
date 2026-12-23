/// <reference lib="dom" />
/** A filename in the header and highlighted lines (COR-3481). */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { selectLines, splitFilename } from './code-block-lines.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: CodeBlock } = await import('./code-block.svelte');
const { highlight } = await import('../../test/fixtures/code-block-ssr-fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const code = 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n';

const paths = {
  plain: {},
  highlighter: { language: 'typescript', highlighter: (source: string) => highlight(source) },
  highlightedHtml: { highlightedHtml: highlight(code) },
};

const highlightedTexts = (container: HTMLElement) =>
  [...container.querySelectorAll('.cinder-code-block__line--highlighted')].map(
    (line) => line.textContent,
  );

describe('selectLines', () => {
  test('takes numbers and inclusive pairs, counting from one', () => {
    expect([...selectLines([1, [3, 4]], 4, () => {})]).toEqual([1, 3, 4]);
    expect([...selectLines([[2, 2]], 4, () => {})]).toEqual([2]);
  });

  test('ignores a range that is backwards, outside the code or not whole, and reports it', () => {
    const ignored: unknown[] = [];
    const ranges = [0, 5, 1.5, Number.NaN, [3, 2], [3, 5], [0, 1]] as const;

    expect(selectLines(ranges, 4, (range) => ignored.push(range)).size).toBe(0);
    expect(ignored).toEqual([...ranges]);
  });
});

describe('splitFilename', () => {
  test('gives the directory, the start of a long segment and its end, which join back', () => {
    expect(splitFilename('src/components/button.svelte')).toEqual({
      directory: 'src/components',
      stem: '',
      end: '/button.svelte',
    });
    expect(splitFilename('a-very-long-component-name.svelte')).toEqual({
      directory: '',
      stem: 'a-very-long-component-n',
      end: 'ame.svelte',
    });
  });

  test('keeps a trailing slash with its segment and a short directory with the name', () => {
    expect(splitFilename('packages/code-block/')).toEqual({
      directory: 'packages',
      stem: '',
      end: '/code-block/',
    });
    expect(splitFilename('src/a.ts')).toEqual({ directory: '', stem: '', end: 'src/a.ts' });
  });

  test('cuts no surrogate pair apart', () => {
    const name = `${'x'.repeat(10)}${'😀'.repeat(12)}`;
    const { stem, end } = splitFilename(name);

    expect(end).toBe('😀'.repeat(10));
    expect(stem + end).toBe(name);
  });
});

describe('CodeBlock filename', () => {
  test('shows the name in a header with the language and Copy, and names the block with it', () => {
    const filename = 'applications/playground/src/routes/code-block.ts';
    const { container, getByRole } = render(CodeBlock, {
      code,
      filename,
      language: 'typescript',
      copyable: true,
      copyFloating: true,
    });

    const block = getByRole('group', { name: filename });
    const header = block.querySelector('.cinder-code-block__meta');
    expect(header?.querySelector('.cinder-code-block__filename')?.textContent).toBe(filename);
    expect(header?.querySelector('.cinder-code-block__language')?.textContent).toBe('typescript');
    expect(header?.querySelector('.cinder-copy-button')).not.toBeNull();
    expect(container.querySelector('.cinder-code-block--floating-meta')).toBeNull();
  });

  test('shows a header for a filename alone, and draws markup in it as text', () => {
    const filename = '<img src=x onerror=alert(1)>.ts';
    for (const path of Object.values(paths)) {
      const { container } = render(CodeBlock, { code, filename, ...path });

      expect(container.querySelector('.cinder-code-block__filename')?.textContent).toBe(filename);
      expect(container.querySelector('img')).toBeNull();
      cleanup();
    }
  });
});

describe('CodeBlock highlightedLines', () => {
  for (const [name, path] of Object.entries(paths)) {
    test(`marks the lines named, of the ${name} code`, () => {
      const { container } = render(CodeBlock, { code, highlightedLines: [2, [3, 4]], ...path });

      expect(highlightedTexts(container)).toEqual(code.split('\n').slice(1, 4));
      expect(container.querySelectorAll('.cinder-code-block__line')).toHaveLength(4);
    });
  }

  test('counts lines of code, so the trailing newline adds none', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(CodeBlock, { code, highlightedLines: [5], ...paths.plain });

      expect(container.querySelector('.cinder-code-block__line')).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('warns about a range that is backwards or outside the code and keeps the others', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(CodeBlock, { code, highlightedLines: [[3, 2], [4, 9], 1] });

      expect(highlightedTexts(container)).toEqual(['const a = 1;']);
      expect(warn.mock.calls.map((call) => call[1])).toEqual(['[3,2]', '[4,9]']);
    } finally {
      warn.mockRestore();
    }
  });

  test('says nothing while the code is still arriving', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(CodeBlock, { code: 'const a', highlightedLines: [3], streaming: true });

      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('keeps a note tone on a line that is also highlighted', () => {
    const { container } = render(CodeBlock, {
      code,
      highlightedLines: [1],
      annotations: [{ line: 1, message: 'Here.' }],
    });

    const line = container.querySelector('.cinder-code-block__line--highlighted');
    expect(line?.classList.contains('cinder-code-block__line--danger')).toBe(true);
  });

  test('copies the code alone, without the filename or any mark', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    for (const path of Object.values(paths)) {
      const { container } = render(CodeBlock, {
        code,
        filename: 'src/totals.ts',
        highlightedLines: [1],
        copyable: true,
        ...path,
      });
      const button = container.querySelector<HTMLButtonElement>('.cinder-copy-button');
      if (!button) throw new Error('No copy button.');
      await fireEvent.click(button);
      cleanup();
    }

    expect(written).toEqual([code, code, code]);
  });

  test('paints a bar as well as a background, over a highlighter background', async () => {
    const css = await Bun.file(new URL('./code-block.css', import.meta.url)).text();

    expect(css).toMatch(
      /:where\(pre\.shiki code\) \.cinder-code-block__line--highlighted \{\s*background: var\(--cinder-accent-background\) !important;/,
    );
    expect(css).toMatch(
      /\.cinder-code-block__line--highlighted::after,\s*\.cinder-code-block__annotation--highlighted::after \{[^}]*background: var\(--cinder-accent-solid\);/,
    );
  });

  test('places the bar by `dir`, never by language', async () => {
    const source = await Bun.file(new URL('./code-block.css', import.meta.url)).text();
    const css = source.replaceAll(/\/\*[\s\S]*?\*\//g, '');
    // The browser spec measures these under a `dir` and a `lang` that disagree.
    expect(css).toMatch(
      /__line--highlighted:where\(\s*:not\(\[dir='rtl'\], \[dir='rtl'\] \*\),[^{]*\)::after \{\s*left: 0;\s*\}/,
    );
    expect(css).toMatch(
      /__line--highlighted:where\(\s*:is\(\[dir='rtl'\], \[dir='rtl'\] \*\):not\([^{]*\)::after \{\s*right: 0;\s*\}/,
    );
    expect(css).not.toMatch(/:lang\(|inset-inline-start/);
  });
});
