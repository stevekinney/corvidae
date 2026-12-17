import { describe, expect, test } from 'bun:test';

const utilitiesCss = await Bun.file(`${import.meta.dir}/utilities.css`).text();

describe('markdown inline code', () => {
  test('clones decoration across wrapped fragments and isolates bidirectional text', () => {
    const rule = utilitiesCss.match(
      /\.cinder-markdown-content\s+:where\(:not\(pre\)\s*>\s*code\)\s*\{([^}]*)\}/,
    )?.[1];

    expect(rule).toContain('-webkit-box-decoration-break: clone');
    expect(rule).toContain('box-decoration-break: clone');
    expect(rule).toContain('unicode-bidi: isolate');
  });
});

describe('markdown list rhythm', () => {
  // Loupe audit round three, 2026-12-16: a loose list's last paragraph margin stacked on the list's.
  test('the last block inside a list item carries no trailing margin', () => {
    const rule = utilitiesCss.match(
      /\.cinder-markdown-content\s+:where\(li\)\s*>\s*:where\(([^)]*)\):last-child\s*\{([^}]*)\}/,
    );

    expect(rule?.[1]).toContain('p');
    expect(rule?.[1]).toContain('ul');
    expect(rule?.[2]).toContain('margin-block-end: 0');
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
