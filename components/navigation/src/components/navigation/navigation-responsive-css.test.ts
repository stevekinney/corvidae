/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
setupHappyDom();
const { cleanup } = await import('@testing-library/svelte');
const { resetEscapeStack } = await import('@lostgradient/foundation/_internal/overlay.ts');

const navigationCss = readFileSync(new URL('./navigation.css', import.meta.url), 'utf8');
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetEscapeStack();
});

afterEach(() => cleanup());

describe('Navigation responsive CSS', () => {
  test('mobile item geometry follows the ResizeObserver-backed mobile panel state', () => {
    expect(navigationCss).toContain('container-name: cinder-navigation;');
    expect(navigationCss).toContain('@container cinder-navigation (max-width: 47.99rem)');
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\[data-cinder-visible\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?inline-size:\s*100%;/,
    );
  });

  test('a bottom bar under 360px drops its edge and tab padding so five labels fit (COR-2445)', () => {
    // The bar cannot query its own size, so its inline padding sits on the tab row.
    expect(navigationCss).toMatch(
      /\.cinder-navigation\[data-cinder-placement='bottom'\]\s*\{[^}]*padding-inline:\s*0;/,
    );
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items \{[^}]*padding-inline:\s*var\(--cinder-space-1\);/,
    );
    expect(navigationCss).toMatch(
      /data-variant='mobile'\]\s*\{[^}]*padding-inline:\s*var\(--cinder-space-0-5\);/,
    );
    expect(navigationCss).toMatch(
      /@container cinder-navigation \(min-width: 22\.5rem\)[\s\S]*?padding-inline:\s*var\(--cinder-space-2\);/,
    );
  });

  test('closed collapsible items are hidden by the container query before hydration', () => {
    expect(navigationCss).toMatch(
      /@container cinder-navigation \(max-width: 47\.99rem\)[\s\S]*?\.cinder-navigation\[data-collapsible='true'\][\s\S]*?\.cinder-navigation__items:not\(\[data-cinder-mobile-panel\]\)\s*\{[\s\S]*?display:\s*none;/,
    );
  });

  test('mobile panels are out of body flow before floating positioning completes', () => {
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\s*\{[\s\S]*?position:\s*fixed;/,
    );
  });

  test('mobile panel scrolls its own overflow instead of painting past the fixed panel', () => {
    // The shared floating-surface base rule only enables scrolling for
    // role="listbox"/"menu"; this panel is neither, so it needs its own
    // overflow: auto or a tall item list clips with no way to reach the rest.
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\s*\{[\s\S]*?overflow:\s*auto;/,
    );
  });

  test('portaled scope keeps the mirrored root class selector-only, not box-producing', () => {
    // The portal scope mirrors `cinder-navigation` purely so root-scoped
    // consumer overrides keep matching while portaled — it must not also
    // pick up the root rule's height/padding/background/border, or the
    // portal target grows a blank second nav bar while the mobile menu is
    // open.
    expect(navigationCss).toMatch(
      /\.cinder-navigation__portal-scope\.cinder-navigation\s*\{[\s\S]*?height:\s*auto;[\s\S]*?padding-inline:\s*0;[\s\S]*?background:\s*none;[\s\S]*?border-bottom:\s*none;/,
    );
  });

  test('portaled scope is not a named container while it is a display:block portal target', () => {
    // The mirrored class also mirrors the root's `container-name:
    // cinder-navigation`. A `display: block` portal target sized to
    // document.body would otherwise be a same-named query container that a
    // future `@container cinder-navigation` rule could resolve against
    // instead of the actual nav bar.
    expect(navigationCss).toMatch(
      /\.cinder-navigation__portal-scope\.cinder-navigation\s*\{[\s\S]*?container-type:\s*normal;[\s\S]*?container-name:\s*none;/,
    );
  });

  test('collapsed menu toggle stays with trailing actions instead of centering between brand and actions', () => {
    expect(navigationCss).toMatch(
      /@container cinder-navigation \(max-width: 47\.99rem\)[\s\S]*?\.cinder-navigation\[data-collapsible='true'\]\[data-cinder-menu-toggle-placement='after-brand'\][\s\S]*?\.cinder-navigation__menu-toggle\s*\{[\s\S]*?margin-inline-start:\s*auto;/,
    );
    expect(navigationCss).not.toMatch(
      /data-cinder-menu-toggle-placement='before-brand'[\s\S]*?margin-inline-start:\s*auto;/,
    );
  });

  test('bottom placement owns tab-bar geometry and label visibility without a new component directory', () => {
    expect(navigationCss).toMatch(
      /\.cinder-navigation\[data-cinder-placement='bottom'\][\s\S]*?border-top:\s*var\(--cinder-border-width\) solid var\(--cinder-border-muted\)/,
    );
    expect(navigationCss).toMatch(
      /\.cinder-navigation\[data-cinder-placement='bottom'\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?flex-direction:\s*column;/,
    );
    expect(navigationCss).toContain("[data-cinder-label-visibility='active']");
    expect(navigationCss).toContain('[data-cinder-navigation-label]');
    expect(existsSync(new URL('../bottom-navigation', import.meta.url))).toBe(false);
  });

  test('bottom tabs make the touch target the dominant bar dimension', () => {
    expect(navigationCss).toMatch(
      /data-cinder-placement='bottom'[\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?min-block-size:\s*4rem;[\s\S]*?padding-block:\s*var\(--cinder-space-1\);/,
    );
  });

  test('bottom tabs also floor the inline axis at the touch-target minimum, not just block', () => {
    // A tab starts at 44px and has no shrink factor, so with enough tabs in a
    // narrow bar it never gets under 44px wide, and the label's own width is
    // the floor above that.
    expect(navigationCss).toMatch(
      /data-cinder-placement='bottom'[\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?flex:\s*1 0 var\(--cinder-touch-target-min\);[\s\S]*?min-block-size:\s*4rem;[\s\S]*?min-inline-size:\s*max-content;/,
    );
  });

  test('the bottom tab row scrolls rather than clipping when the touch floor overflows it', () => {
    // The inline floor above is non-negotiable, so enough tabs in a narrow bar WILL
    // exceed the container. Without an overflow strategy the excess is clipped and
    // unreachable, because a bottom bar is normally sticky or fixed inside a clipping
    // host — the floor would then trade one accessibility failure for another.
    const bottomItemsRule =
      navigationCss.match(
        /\.cinder-navigation\[data-cinder-placement='bottom'\] \.cinder-navigation__items \{[^}]*\}/,
      )?.[0] ?? '';

    expect(bottomItemsRule).toContain('overflow-x: auto');
    expect(bottomItemsRule).not.toContain('overflow-x: hidden');

    // Scrolling one axis clips the other, and each tab draws its focus ring inside itself, so the
    // row needs no room around the tabs. Room with a negative margin made the page scroll (COR-3572).
    expect(bottomItemsRule).not.toContain('margin-block');
    expect(bottomItemsRule).not.toContain('padding-block');
  });

  test('top-collapsible mobile active items use row selection instead of the horizontal underline', () => {
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\[data-cinder-visible\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?border-bottom:\s*none;/,
    );
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\[data-cinder-visible\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\]\[data-active='true'\][\s\S]*?background-color:\s*var\(--cinder-surface-inset\);/,
    );
  });

  test('top-collapsible mobile panel rows meet the touch-target minimum', () => {
    // navigation-item.css's shared base rule only floors this row at
    // `min-height: 2rem` (32px); nothing in the mobile-panel rule overrode
    // that until now, so the row rendered under the 44px floor.
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\[data-cinder-visible\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?min-block-size:\s*var\(--cinder-touch-target-min\);/,
    );
  });

  test('top-collapsible mobile panel rows are concentric with the panel, not a smaller radius step', () => {
    // The panel is `--cinder-radius-md` inset by its own `--cinder-space-2`
    // padding (this file's `.cinder-navigation__items[data-cinder-mobile-panel]`
    // rule overrides `cinder-_floating-surface`'s default padding). The row's
    // radius must be derived from that same pair of tokens, not an unrelated
    // step off the scale like `--cinder-radius-sm`.
    expect(navigationCss).toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\[data-cinder-visible\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?border-radius:\s*calc\(var\(--cinder-radius-md\) - var\(--cinder-space-2\)\);/,
    );
    expect(navigationCss).not.toMatch(
      /\.cinder-navigation__items\[data-cinder-mobile-panel\]\[data-cinder-visible\][\s\S]*?\.cinder-navigation-item\[data-variant='mobile'\][\s\S]*?border-radius:\s*var\(--cinder-radius-sm\);/,
    );
  });

  test('the current bottom tab is an accent icon and label with no fill and no top border (COR-2315)', () => {
    const tab = declarationsFor(
      navigationCss,
      ".cinder-navigation[data-cinder-placement='bottom'] .cinder-navigation-item[data-variant='mobile']",
    );
    expect(tab.get('border-top')).toBe('none');
    const active = declarationsFor(
      navigationCss,
      ".cinder-navigation[data-cinder-placement='bottom'] .cinder-navigation-item[data-variant='mobile'][data-active='true']",
    );
    expect(active.get('color')).toBe('var(--cinder-accent-text)');
    expect(active.get('background-color')).toBe('transparent');
    expect(active.has('border-top-color')).toBe(false);
    expect(active.get('background-color')).not.toContain('surface-inset');
  });

  test('a bottom tab draws its icon at 20px above the label', () => {
    const icon = declarationsFor(
      navigationCss,
      ".cinder-navigation[data-cinder-placement='bottom'] .cinder-navigation-item[data-variant='mobile'] .cinder-navigation-item__icon > svg",
    );
    expect(icon.get('inline-size')).toBe('1.25rem');
    expect(icon.get('block-size')).toBe('1.25rem');
  });
});

describe('Navigation bottom tab focus ring', () => {
  test('paints inside the tab, which runs to the bottom of the screen where an outside ring is cut off', () => {
    const ring = declarationsFor(
      navigationCss,
      ".cinder-navigation[data-cinder-placement='bottom'] .cinder-navigation-item:focus-visible",
    );
    expect(ring.get('box-shadow')?.replace(/\s+/g, ' ')).toBe(
      'inset 0 0 0 var(--cinder-ring-width) var(--_cinder-navigation-item-ring, var(--cinder-ring-color))',
    );
  });
});
