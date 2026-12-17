import { describe, expect, test } from 'bun:test';

// Round three of the design audit: pins for the table's scroll cue, its current-row mark, the sort
// button's room for its focus ring, and the stacked sort control's inset. Each is a visual rule no
// layout engine here can measure, so the stylesheet's own declarations are the contract.

const css = await Bun.file(new URL('./table.css', import.meta.url)).text();

function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} exists`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('the scroll cue of a framed table', () => {
  test('is a 4rem fade, wider than the shared 1.5rem one, solid for its last 1rem, plus a darkened trailing edge', () => {
    // Round 4: at 3rem a half-cut column stub ("R", "M") still showed at the edge, so the fade is
    // wider and fully opaque over the last 1rem, where such a stub sits.
    expect(css).toContain('--_cinder-table-scroll-cue-size: var(--cinder-space-16);');
    expect(css).toContain('var(--_cinder-scroll-fade-color) calc(100% - var(--cinder-space-4))');
    const rule = css.match(
      /\.cinder-table-scroll:not\(\[data-cinder-frameless\]\)\[data-cinder-overflows-inline-end\]::before\s*\{([^}]*)\}/s,
    );
    expect(rule![1]).toContain('var(--_cinder-table-scroll-cue-size)');
    expect(rule![1]).toContain('box-shadow: inset');
    expect(rule![1]).toContain('var(--_cinder-table-scroll-cue-edge)');
  });

  test('mirrors for a right-to-left table', () => {
    const rule = css.match(
      /\[data-cinder-overflows-inline-end\]:is\(\s*\[dir='rtl'\],\s*\[dir='rtl'\] \*\s*\)::before\s*\{([^}]*)\}/s,
    );
    expect(rule![1]).toContain('box-shadow: inset var(--cinder-space-1)');
  });
});

describe('the current or open row', () => {
  test('carries a solid bar on its inline-start edge, not a tint alone', () => {
    expect(css).toMatch(
      /\.cinder-table \.cinder-table__row:is\(\[data-cinder-open\], \[data-cinder-current\]\) > :first-child \{[^}]*box-shadow: inset var\(--cinder-space-1\) 0 0 var\(--cinder-accent-solid\)/s,
    );
  });
});

describe('the sort button', () => {
  test('pads its label so the inset focus ring has room, and offsets the padding so the label stays put', () => {
    const body = ruleBody('.cinder-table__sort-button');
    expect(body).toContain('padding-inline: var(--cinder-space-1);');
    expect(body).toContain('margin-inline: calc(-1 * var(--cinder-space-1));');
    expect(body).toContain('width: calc(100% + 2 * var(--cinder-space-1));');
  });
});

describe('the stacked sort control', () => {
  test('is inset by the ring so the select ring is not clipped by the scroll box', () => {
    expect(ruleBody('.cinder-table__stack-sort')).toContain(
      'padding-inline: var(--cinder-space-1);',
    );
  });
});

describe('the sortable header hover tint', () => {
  test('fills the whole header cell, never only the button inside its padding', () => {
    expect(css).toMatch(
      /\.cinder-table__header-cell:has\(\s*> \.cinder-table__header-content > \.cinder-table__sort-button:hover\s*\)\s*\{/,
    );
    expect(css).not.toMatch(/\.cinder-table__sort-button:hover\s*\{/);
  });
});
