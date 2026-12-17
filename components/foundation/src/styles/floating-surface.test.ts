import { describe, expect, test } from 'bun:test';

describe('floating surface shared recipe', () => {
  test('base surface keeps overflow visible so arrows are not clipped', async () => {
    const css = await Bun.file(`${import.meta.dir}/components/_floating-surface.css`).text();

    expect(css).toMatch(/\.cinder-_floating-surface\s*\{[\s\S]*?overflow:\s*visible;/);
    expect(css).toMatch(
      /\.cinder-_floating-surface:where\(\[role='listbox'\], \[role='menu'\]\)\s*\{[^}]*overflow:\s*auto;/,
    );
    // Neither a menu (Loupe audit round two, 2026-12-16) nor a listbox (round four, 2026-12-17: a
    // reserved gutter left dead space and an off-centre active row) reserves a scrollbar gutter.
    expect(css).not.toContain('scrollbar-gutter: stable');
    expect(css).not.toMatch(/\[role='(menu|listbox)'\]\)\s*\{[^}]*scrollbar-gutter/);
  });

  test('preserves a usable docked sheet without covering an ordinary bottom bar', async () => {
    const css = await Bun.file(`${import.meta.dir}/components/_floating-surface.css`).text();

    expect(css).toMatch(/--_cinder-sheet-min-height:\s*16rem;/);
    expect(css).toMatch(
      /--_cinder-sheet-bottom:\s*min\(\s*var\(--_cinder-docked-action-bar-height, 0px\),\s*max\(10dvh, calc\(100dvh - var\(--_cinder-sheet-min-height\)\)\)\s*\);/,
    );
    // COR-2922: the cap counts from the top of the viewport, so a lifted sheet leaves 10dvh of
    // the page (its app bar) above it, and the 16rem floor wins only on a very short viewport.
    expect(css).toMatch(
      /--_cinder-sheet-max-height:\s*max\(\s*min\(var\(--_cinder-sheet-min-height\), calc\(100dvh - var\(--_cinder-sheet-bottom\)\)\),\s*min\(90dvh, calc\(100dvh - var\(--_cinder-sheet-bottom\) - 10dvh\)\)\s*\);/,
    );
  });
});

describe('floating surface edge', () => {
  // Loupe audit round three, 2026-12-16: a popup and the field beneath it both paint the raised
  // fill, and the shadow does not show on a dark page, so the popup draws the strong edge.
  test('draws the strong structural edge, not the faint one', async () => {
    const css = await Bun.file(`${import.meta.dir}/components/_floating-surface.css`).text();
    const root = css.match(/\.cinder-_floating-surface\s*\{[^}]*\}/)?.[0] ?? '';
    expect(root).toContain('solid var(--cinder-border-strong);');
    expect(root).not.toMatch(/solid var\(--cinder-border\);/);
  });
});
