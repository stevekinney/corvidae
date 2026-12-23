/// <reference lib="dom" />
import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { resetEscapeStack, resetScrollLock } from '@lostgradient/foundation/_internal/overlay.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { parse } from 'postcss';
import {
  emptySnippet,
  installDrawerDialogStubs,
  installDrawerStyleProbe,
} from './drawer-test-helpers.ts';

setupHappyDom();
installDrawerDialogStubs();
const restoreDrawerStyles = installDrawerStyleProbe();
const { cleanup, render } = await import('@testing-library/svelte');
const { default: Drawer } = await import('./drawer.svelte');
const drawerCss = await Bun.file(new URL('./drawer.css', import.meta.url)).text();

afterAll(() => {
  restoreDrawerStyles();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetScrollLock();
  resetEscapeStack();
});
describe('Drawer', () => {
  test('a bottom drawer shows the grabber by default, aria-hidden (row 05d)', () => {
    const { container } = render(Drawer, {
      props: { open: true, placement: 'bottom', title: 'Test', children: emptySnippet },
    });
    const handle = container.querySelector('.cinder-drawer__drag-handle');
    expect(handle).not.toBeNull();
    expect(handle?.getAttribute('aria-hidden')).toBe('true');
  });
  test('dragHandleVisible=false opts a bottom drawer out of the grabber', () => {
    const { container } = render(Drawer, {
      props: {
        open: true,
        placement: 'bottom',
        title: 'Test',
        dragHandleVisible: false,
        children: emptySnippet,
      },
    });
    expect(container.querySelector('.cinder-drawer__drag-handle')).toBeNull();
  });
  test('drag handle never renders on side placements even when dragHandleVisible=true', () => {
    const { container } = render(Drawer, {
      props: {
        open: true,
        placement: 'right',
        title: 'Test',
        dragHandleVisible: true,
        children: emptySnippet,
      },
    });
    expect(container.querySelector('.cinder-drawer__drag-handle')).toBeNull();
  });
  test('drawer.css paints the close button at 28px and reaches 44px by a pseudo-element hit area', async () => {
    const cssText = drawerCss;
    const closeRule = cssText.split('.cinder-drawer__close {')[1]?.split('}')[0];
    expect(closeRule).toContain('width: 1.75rem');
    expect(closeRule).toContain('height: 1.75rem');
    const hitRule = cssText.split('.cinder-drawer__close::after {')[1]?.split('}')[0];
    expect(hitRule).toContain('position: absolute');
    expect(hitRule).toContain('inline-size: 44px');
    expect(hitRule).toContain('block-size: 44px');
  });
  test('a sheet header is a 12px grabber band plus a 28px button with 6px above and below, about 52px', () => {
    expect(drawerCss).toMatch(
      /\.cinder-drawer__panel\[data-cinder-placement='bottom'\] \.cinder-drawer__header \{\s*padding-block: var\(--cinder-space-1-5\);/,
    );
  });
  test('drawer.css draws the grabber as a 36 by 4 pill in a 12px band', async () => {
    const cssText = drawerCss;
    const handleRule = cssText.split('.cinder-drawer__drag-handle {')[1]?.split('}')[0];
    expect(handleRule).toContain('min-height: var(--cinder-space-3)');
    const pillRule = cssText.split('.cinder-drawer__drag-handle-pill {')[1]?.split('}')[0];
    expect(pillRule).toContain('width: 2.25rem');
    expect(pillRule).toContain('height: 0.25rem');
  });
  test('drawer.css lifts the bottom panel above the keyboard and shrinks its cap by it (row 05j)', () => {
    expect(drawerCss).toMatch(
      /\.cinder-drawer__panel\[data-cinder-placement='bottom'\]\s*\{[^}]*bottom:\s*var\(--_cinder-keyboard-inset, 0px\);/s,
    );
    expect(drawerCss).toMatch(
      /max-height:\s*calc\(90dvh - var\(--_cinder-keyboard-inset, 0px\)\);/,
    );
  });
  test('drawer.css caps the bottom panel and keeps overflow inside the body', async () => {
    const cssText = drawerCss;

    expect(cssText).toMatch(
      /\.cinder-drawer__panel\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/s,
    );
    expect(cssText).toMatch(
      /\.cinder-drawer__panel\[data-cinder-placement='bottom'\]\s*\{[^}]*max-height:\s*calc\(90dvh - var\(--_cinder-keyboard-inset, 0px\)\);/s,
    );
    expect(cssText).not.toMatch(/max-block-size:\s*90dvh;/s);
    expect(cssText).toMatch(
      /\.cinder-drawer__body\s*\{[^}]*flex:\s*1;[^}]*min-block-size:\s*0;[^}]*overflow-y:\s*auto;/s,
    );
    expect(cssText).toMatch(/\.cinder-drawer__header\s*\{[^}]*flex-shrink:\s*0;/s);
    expect(cssText).toMatch(/\.cinder-drawer__footer\s*\{[^}]*flex-shrink:\s*0;/s);
  });
  test('body uses the panel surface beneath header and footer', async () => {
    const cssText = drawerCss;
    expect(cssText).toMatch(
      /\.cinder-drawer__body\s*\{[^}]*background:\s*var\(--cinder-surface-raised\)/s,
    );
  });

  // ---------------------------------------------------------------------------
  // Motion contract: every placement must have BOTH a closing rule and a
  // matching @starting-style rule, or that placement pops in with no from-state
  // while the backdrop fades (the asymmetric "eases out, pops in" defect).
  // ---------------------------------------------------------------------------
});

// COR-1552: a non-modal Drawer is a side panel, so it reads as a region of the page rather than a
// raised sheet: the panel is the inset surface, and the header, body and footer are transparent so
// that one surface shows through. Modal drawers keep the raised panel and the stacked surfaces.
describe('Drawer surfaces by mode (COR-1552)', () => {
  const NON_MODAL = ".cinder-drawer[data-cinder-modal='false']";
  const DEFAULT_SURFACE = `${NON_MODAL}[data-cinder-surface='default']`;

  test.each(['inset', 'default', undefined] as const)(
    'surface=%s is reflected only on a non-modal drawer',
    (surface) => {
      const props = {
        open: true,
        title: 'Inspector',
        children: emptySnippet,
        ...(surface && { surface }),
      };
      const nonModal = render(Drawer, { props: { ...props, modal: false } });
      const modal = render(Drawer, { props });

      expect(nonModal.container.querySelector('aside')?.getAttribute('data-cinder-surface')).toBe(
        surface ?? 'inset',
      );
      expect(modal.container.querySelector('dialog')?.hasAttribute('data-cinder-surface')).toBe(
        false,
      );
    },
  );

  test('the default surface overrides the panel and both fades', () => {
    for (const [part, property] of [
      ['panel', 'background'],
      ['body', '--_cinder-scroll-fade-color'],
      ['footer', '--_cinder-drawer-footer-fade-color'],
    ] as const) {
      expect(
        declarationsFor(drawerCss, `${DEFAULT_SURFACE} .cinder-drawer__${part}`).get(property),
      ).toBe('var(--cinder-surface)');
    }
  });

  /** The last value any rule with this exact selector gives the property. */
  function declared(selector: string, property: string): string | undefined {
    let value: string | undefined;
    parse(drawerCss).walkRules((rule) => {
      if (!rule.selectors.includes(selector)) return;
      rule.walkDecls(property, (declaration) => {
        value = declaration.value;
      });
    });
    return value;
  }

  test('a non-modal panel paints the inset surface', () => {
    expect(declared(`${NON_MODAL} .cinder-drawer__panel`, 'background')).toBe(
      'var(--cinder-surface-inset)',
    );
  });

  test('a non-modal header, body and footer paint transparent', () => {
    for (const part of ['header', 'body', 'footer']) {
      expect(declared(`${NON_MODAL} .cinder-drawer__${part}`, 'background'), part).toBe(
        'transparent',
      );
    }
  });

  test('a non-modal body fades its scroll edge into the inset surface', () => {
    expect(declared(`${NON_MODAL} .cinder-drawer__body`, '--_cinder-scroll-fade-color')).toBe(
      'var(--cinder-surface-inset)',
    );
    expect(
      declarationsFor(drawerCss, `${NON_MODAL} .cinder-drawer__footer`).get(
        '--_cinder-drawer-footer-fade-color',
      ),
    ).toBe('var(--cinder-surface-inset)');
  });

  test('a modal drawer paints the raised surface throughout, as the Modal does (COR-2448 AC6)', () => {
    expect(declared('.cinder-drawer__panel', 'background')).toBe('var(--cinder-surface-raised)');
    expect(declared('.cinder-drawer__header', 'background')).toBe('var(--cinder-surface-raised)');
    expect(declared('.cinder-drawer__body', 'background')).toBe('var(--cinder-surface-raised)');
    expect(declared('.cinder-drawer__body', '--_cinder-scroll-fade-color')).toBe(
      'var(--cinder-surface-raised)',
    );
    expect(declared('.cinder-drawer__footer', 'background')).toBe('var(--cinder-surface-raised)');
  });

  // Safari shows what is painted past the viewport's bottom edge, under its toolbar and above the
  // keyboard. The sheet paints its surface there, and the dialog's own overflow clipped it away.
  test('a bottom sheet paints its surface past the edge, and the dialog does not clip it', () => {
    expect(declared('.cinder-drawer', 'overflow')).toBe('visible');
    expect(declared(".cinder-drawer__panel[data-cinder-placement='bottom']", 'box-shadow')).toMatch(
      /0 \d+rem 0 0 var\(--cinder-surface-raised\)/,
    );
  });
});
