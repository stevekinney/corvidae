import { describe, expect, spyOn, test } from 'bun:test';

import { chatCodeHighlighter, codeHighlighter } from './code-highlighter.ts';

describe('codeHighlighter', () => {
  test('loads the curated TypeScript and JSON grammars with the dual theme pair', async () => {
    const typescript = await codeHighlighter('const answer: number = 42;', 'typescript');
    const json = await codeHighlighter('{"answer":42}', 'json');

    expect(typescript).toContain('shiki');
    expect(typescript).toContain('<span');
    expect(json).toContain('shiki');
    expect(json).toContain('<span');
  });
});

describe('chatCodeHighlighter', () => {
  const samples: ReadonlyArray<readonly [string, string]> = [
    ['json', '{"answer":42}'],
    ['typescript', 'const answer: number = 42;'],
    ['ts', 'const answer: number = 42;'],
    ['javascript', 'const answer = 42;'],
    ['js', 'const answer = 42;'],
    ['python', 'answer = 42'],
    ['py', 'answer = 42'],
    ['markdown', '# Heading'],
    ['md', '# Heading'],
    ['bash', 'echo "hi"'],
    ['sh', 'echo "hi"'],
    ['shell', 'echo "hi"'],
    ['zsh', 'echo "hi"'],
    ['shellscript', 'echo "hi"'],
    ['yaml', 'answer: 42'],
    ['yml', 'answer: 42'],
    ['sql', 'select 1;'],
    ['svelte', '<p>{answer}</p>'],
    ['html', '<p>hi</p>'],
    ['css', 'p { color: red; }'],
    ['postcss', 'p { color: red; }'],
    ['diff', '+ added'],
  ];

  test.each(samples)('highlights %s in both themes', async (language, code) => {
    const html = await chatCodeHighlighter(code, language);

    expect(html).toContain('shiki');
    expect(html).toContain('github-light');
    expect(html).toContain('github-dark');
    expect(html).toContain('<span style=');
  });

  test('renders a language outside the curated list as escaped plain text, with a warning', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const html = await chatCodeHighlighter('main = print "<hi>"', 'haskell');

      expect(html).toContain('shiki-plaintext');
      expect(html).not.toContain('<span');
      expect(html).toContain('&lt;hi&gt;');
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
