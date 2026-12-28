import { describe, expect, test } from 'bun:test';

// On a phone the band row's muted reason takes its own line under the title (it was squeezed into a
// 12ch sliver beside it), and the disclosure label may wrap instead of escaping its button at 200%
// text. Rules that need layout cannot run here, so the stylesheet is the contract.

const css = await Bun.file(new URL('./stacked-list-item.css', import.meta.url)).text();

describe('the band row on a phone', () => {
  test('is a grid whose reason takes the whole second row', () => {
    const block = css.slice(
      css.indexOf(
        ".cinder-stacked-list-item:not([data-cinder-phone-width='viewport'])\n      .cinder-stacked-list-item__band-toggle {",
      ),
    );
    expect(block).toContain('display: grid;');
    expect(block).toMatch(/__band-meta \{[^}]*grid-column: 2 \/ -1;[^}]*grid-row: 2;/s);
    expect(block).toMatch(/__band-label \{[^}]*grid-column: 3;[^}]*grid-row: 1;/s);
  });

  test('a row that follows the window takes the same arrangement', () => {
    expect(css).toMatch(
      /\[data-cinder-phone-width='viewport'\]\[data-cinder-phone-width\]\s*\.cinder-stacked-list-item__band-meta \{[^}]*grid-row: 2;/s,
    );
  });

  test('the disclosure label wraps and shrinks instead of overflowing its button', () => {
    const rule = css.match(/\n {2}\.cinder-stacked-list-item__band-label \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('flex: 0 1 auto;');
    expect(rule).toContain('min-inline-size: 0;');
    expect(rule).toContain('overflow-wrap: anywhere;');
    expect(rule).not.toContain('nowrap');
  });
});
