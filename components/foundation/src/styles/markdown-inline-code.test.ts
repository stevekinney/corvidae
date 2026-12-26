import { describe, expect, test } from 'bun:test';

const utilitiesCss = await Bun.file(`${import.meta.dir}/utilities.css`).text();

describe('markdown inline code', () => {
  test('clones decoration across wrapped fragments and isolates bidirectional text', () => {
    const rule = utilitiesCss.match(/&:where\(:not\(pre\)\s*>\s*code\)\s*\{([^}]*)\}/)?.[1];

    expect(rule).toContain('-webkit-box-decoration-break: clone');
    expect(rule).toContain('box-decoration-break: clone');
    expect(rule).toContain('unicode-bidi: isolate');
  });
});

describe('markdown list rhythm', () => {
  // Loupe audit round three, 2026-12-16: a loose list's last paragraph margin stacked on the list's.
  test('the last block inside a list item carries no trailing margin', () => {
    const rule = utilitiesCss.match(
      /:where\(li\)\s*>\s*&:where\(([^)]*)\):last-child\s*\{([^}]*)\}/,
    );

    expect(rule?.[1]).toContain('p');
    expect(rule?.[1]).toContain('ul');
    expect(rule?.[2]).toContain('margin-block-end: 0');
  });
});

describe('markdown heading scale', () => {
  // Loupe audit round four, 2026-12-17: with a 14px body the h2 at 16px read as body text.
  const markdownSizes = utilitiesCss.match(
    /\.cinder-markdown-content:where\(\.cinder-markdown\) \{([^}]*)\}/,
  )?.[1];
  const sizeOf = (level: string) =>
    markdownSizes?.match(
      new RegExp(`--_cinder-prose-${level}-size: var\\(--cinder-text-([a-z0-9]+)\\)`),
    )?.[1];

  test('steps down by a visible size from level one to three', () => {
    expect(sizeOf('h1')).toBe('2xl');
    expect(sizeOf('h2')).toBe('xl');
    expect(sizeOf('h3')).toBe('lg');
    // One property covers levels four to six.
    expect(sizeOf('h4')).toBe('base');
  });
});

describe('revealed skip link', () => {
  // Loupe audit round three, 2026-12-16: a revealed skip link was flat over the navigation.
  test('floats over the page with the medium shadow', () => {
    const start = utilitiesCss.indexOf('.cinder-sr-only-focusable:focus-visible,');
    const rule = utilitiesCss.slice(start, utilitiesCss.indexOf('}', start));

    expect(rule).toContain('box-shadow: var(--cinder-shadow-md);');
  });
});
