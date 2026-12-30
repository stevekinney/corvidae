/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { parse, type AtRule } from 'postcss';

setupHappyDom();

describe('Card CSS contract', () => {
  test('default body uses the panel surface', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-card__body\s*\{[^}]*background:\s*var\(--cinder-surface\)/s);
  });

  test('padding="none" targets only the body', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();

    expect(css).toContain(".cinder-card__body[data-cinder-padding='none']");
    expect(css).not.toContain(".cinder-card[data-cinder-padding='none']");
  });

  test('a list that fills the card starts its rows on the line the title does', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const header = css.match(/\n {2}\.cinder-card__header\s*\{[^}]*padding:\s*\S+\s+([^;]+);/)?.[1];
    const inset = css.match(/--cinder-data-list-inline-inset:\s*([^;]+);/)?.[1];

    expect(header).toBeDefined();
    expect(inset).toBe(header);
  });

  test('a body under a header on the same fill does not stack its padding on the header gap', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const rule = parse(css)
      .toString()
      .match(/\+\s*\.cinder-card__body:not\([^)]*\)\s*\{([^}]*)\}/)?.[1];

    expect(rule).toContain('padding-block-start: 0');
    // A divider or a muted header draws an edge between them, so the body keeps its padding there.
    expect(css).toMatch(/__header:not\(\[data-cinder-divider\], \[data-cinder-tone='muted'\]\)/);
  });

  test('title uses the primary text token', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const titleBlock = css.match(/\.cinder-card__title\s*\{[^}]*\}/)?.[0] ?? '';
    expect(titleBlock).toContain('color: var(--cinder-text-default)');
    expect(titleBlock).not.toContain('color: var(--cinder-text-muted)');
  });

  test('well footer preserves an explicit muted tone', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();

    expect(css).toContain(".cinder-card__footer:not([data-cinder-tone='muted'])");
  });

  test('danger cards preserve explicit muted body and footer tones', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();

    expect(css).toContain(".cinder-card__body:not([data-cinder-tone='muted'])");
    expect(css).toContain(".cinder-card__footer:not([data-cinder-tone='muted'])");
  });

  test('danger tone paints the container surface and icon; the border comes from the border edge', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const dangerBlock =
      css.match(/\.cinder-card\[data-cinder-tone='danger'\]\s*\{[^}]*\}/)?.[0] ?? '';
    const iconBlock = css.match(/\.cinder-card__risk-icon\s*\{[^}]*\}/)?.[0] ?? '';

    expect(dangerBlock).toContain('background');
    expect(dangerBlock).not.toContain('border-color');
    expect(dangerBlock).toContain('var(--cinder-status-danger-background)');
    expect(css).toContain("[data-cinder-tone='danger'][data-cinder-edge='border']");
    expect(css).toContain(".cinder-card[data-cinder-tone='danger'] > .cinder-card__header");
    expect(css).toContain(
      ".cinder-card[data-cinder-tone='danger'] > .cinder-card__header .cinder-card__title",
    );
    expect(css).toContain(".cinder-card[data-cinder-tone='danger'] > .cinder-card__footer");
    expect(iconBlock).toContain('var(--cinder-status-danger-text)');
  });

  test('a resting card draws no edge, and transitions border/shadow/background', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const baseBlock = css.match(/\.cinder-card\s*\{[^}]*\}/)?.[0] ?? '';
    expect(baseBlock).toContain('border: var(--cinder-border-width) solid transparent');
    expect(baseBlock).toContain('box-shadow: none');
    expect(baseBlock).toMatch(/transition:[^;]*border-color var\(--cinder-duration-fast\)/s);
    expect(baseBlock).toMatch(/transition:[^;]*box-shadow var\(--cinder-duration-fast\)/s);
    expect(baseBlock).toMatch(/transition:[^;]*background-color var\(--cinder-duration-fast\)/s);
  });

  test('a default-edge card draws the page hairline, and a plain card still draws none (COR-2697)', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const noneBlock = css.match(/\.cinder-card\[data-cinder-edge='none'\]\s*\{[^}]*\}/)?.[0] ?? '';
    // The page hairline: drawn in light, transparent in dark, where the surface step parts a card
    // from the page (owner decision, COR-2697). A structural border on the root would break COR-2311.
    expect(noneBlock).toContain('border-color: var(--_cinder-page-edge)');
    // The plain variant's transparent border comes later at the same specificity, so it wins.
    const plainIndex = css.indexOf(".cinder-card[data-cinder-variant='plain'] {");
    expect(plainIndex).toBeGreaterThan(css.indexOf(".cinder-card[data-cinder-edge='none'] {"));
    expect(css.slice(plainIndex, css.indexOf('}', plainIndex))).toContain(
      'border-color: transparent',
    );
  });

  test('hover strengthens only the edge the card has, under a hover-capable pointer', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const hoverSection = css.match(/@media \(hover: hover\)\s*\{[\s\S]*?\n {2}\}/)?.[0] ?? '';
    const borderHover =
      hoverSection.match(
        /\.cinder-card\[data-cinder-edge='border'\]\[data-cinder-interactive\]:hover\s*\{[^}]*\}/,
      )?.[0] ?? '';
    const shadowHover =
      hoverSection.match(
        /\.cinder-card\[data-cinder-edge='shadow'\]\[data-cinder-interactive\]:hover\s*\{[^}]*\}/,
      )?.[0] ?? '';
    expect(borderHover).toContain('border-color: var(--cinder-border-strong)');
    expect(borderHover).not.toContain('box-shadow');
    expect(shadowHover).toContain('box-shadow: var(--cinder-shadow-md)');
    expect(shadowHover).not.toContain('border-color');
  });

  test('focus-visible paints the ring on the card for both the anchor and stretched-action cases', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const anchorFocusBlock =
      css.match(/\.cinder-card\[data-cinder-interactive\]:focus-visible\s*\{[^}]*\}/)?.[0] ?? '';
    const actionFocusBlock =
      css.match(
        /\.cinder-card\[data-cinder-interactive\]:has\(\.cinder-card__action:focus-visible\)\s*\{[^}]*\}/,
      )?.[0] ?? '';
    expect(anchorFocusBlock).toContain('var(--_cinder-focus-ring-shadow)');
    expect(actionFocusBlock).toContain('var(--_cinder-focus-ring-shadow)');
    // The stretched hit-target button itself must never show its own ring — the
    // parent .cinder-card owns it, so this case is visible on the card, not the control.
    const actionOwnRing = css.match(/\.cinder-card__action:focus-visible\s*\{[^}]*\}/)?.[0] ?? '';
    expect(actionOwnRing).toContain('outline: none');
  });

  test('a card never draws a border and a shadow together', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const root = parse(css);

    function declarations(selector: string): Map<string, string> {
      const found = new Map<string, string>();
      root.walkRules((rule) => {
        if (rule.parent?.type === 'atrule' && (rule.parent as AtRule).name === 'media') return;
        if (!rule.selectors.includes(selector)) return;
        rule.walkDecls((declaration) => {
          found.set(declaration.prop, declaration.value);
        });
      });
      return found;
    }

    const border = new Map([
      ...declarations('.cinder-card'),
      ...declarations(".cinder-card[data-cinder-edge='border']"),
    ]);
    const shadow = new Map([
      ...declarations('.cinder-card'),
      ...declarations(".cinder-card[data-cinder-edge='shadow']"),
    ]);

    // The default edge is none: a transparent border holds the box, and there is no shadow.
    expect(declarations('.cinder-card').get('border')).toBe(
      'var(--cinder-border-width) solid transparent',
    );
    expect(declarations('.cinder-card').get('box-shadow')).toBe('none');
    // The border edge: a visible border and no shadow.
    expect(border.get('border-color')).toBe('var(--cinder-border)');
    expect(border.get('box-shadow')).toBe('none');
    // The shadow edge: a shadow and a transparent border (the 1px stays in the box).
    expect(shadow.get('box-shadow')).toBe('var(--cinder-shadow-sm), var(--_cinder-card-edge-ring)');
    expect(shadow.get('border-color')).toBe('transparent');
  });

  test('the shadow edge wins over the danger border colour', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const danger = css.indexOf(".cinder-card[data-cinder-tone='danger'] {");
    const shadowEdge = css.indexOf(".cinder-card[data-cinder-edge='shadow'] {");
    expect(danger).toBeGreaterThan(-1);
    expect(shadowEdge).toBeGreaterThan(danger);
  });

  test('the elevation range and its flat well/danger exceptions are gone', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    expect(css).not.toContain('data-cinder-elevation');
  });

  test('a card protects its content height and keeps its footer at the bottom', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const card = css.match(/\.cinder-card\s*\{[^}]*\}/)?.[0] ?? '';
    const body = css.match(/\.cinder-card__body\s*\{[^}]*\}/)?.[0] ?? '';
    expect(card).toContain('min-block-size: min-content');
    expect(card).not.toMatch(/^\s*block-size:/m);
    expect(card).toContain('display: flex');
    expect(card).toContain('flex-direction: column');
    expect(body).toContain('flex: 1 1 auto');
  });

  test('the title is never smaller than the body text, and the bleed has a fallback', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const title = css.match(/\.cinder-card__title\s*\{[^}]*\}/)?.[0] ?? '';
    expect(title).toContain('font-size: var(--cinder-text-base)');
    expect(css).not.toMatch(/var\(--cinder-card-mobile-bleed\)/);
    expect(css).toContain(
      "[data-cinder-tone='danger'] > .cinder-card__header .cinder-card__description",
    );
  });

  test('the header divider is opt-in', async () => {
    const css = await Bun.file(new URL('./card.css', import.meta.url)).text();
    const header = css.match(/\.cinder-card__header\s*\{[^}]*\}/)?.[0] ?? '';
    const divider =
      css.match(/\.cinder-card__header\[data-cinder-divider\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(header).not.toContain('border');
    expect(divider).toContain(
      'border-bottom: var(--cinder-border-width) solid var(--cinder-border-muted)',
    );
    expect(css).not.toMatch(
      /\.cinder-card\[data-cinder-tone='danger'\] > \.cinder-card__header\s*\{[^}]*border-bottom/s,
    );
  });
});
