/// <reference lib="dom" />
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  getItemsRegion,
  setCollapsedMobileLayout,
  waitForMobilePanelPosition,
  withResizeObserver,
} from './navigation-test-helpers.ts';

setupHappyDom();
const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { resetEscapeStack } = await import('@lostgradient/foundation/_internal/overlay.ts');
const { default: Harness } = await import('./_navigation-mega-menu-harness.svelte');
const { tick } = await import('svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  resetEscapeStack();
});

function megaMenuNav(): HTMLElement {
  return requiredInstance(document.body.querySelector('nav[aria-label="Products"]'), HTMLElement);
}

function productsTrigger(): HTMLButtonElement {
  return requiredInstance(megaMenuNav().querySelector('button'), HTMLButtonElement);
}

describe('Navigation hosting a MegaMenu', () => {
  test('at desktop width the MegaMenu sits in the items region and opens with overlay placement', async () => {
    const { container } = render(Harness);
    await tick();
    expect(getItemsRegion(container).contains(megaMenuNav())).toBe(true);

    const trigger = productsTrigger();
    await fireEvent.click(trigger);

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const panelId = trigger.getAttribute('aria-controls') ?? '';
    expect(panelId).not.toBe('');
    expect(document.getElementById(panelId)).not.toBeNull();
    const viewport = megaMenuNav().querySelector('[data-cinder-viewport-placement]');
    expect(viewport?.getAttribute('data-cinder-viewport-placement')).toBe('overlay');
  });

  test('the nested nav has its own label distinct from the bar', () => {
    render(Harness);
    const barLabel = document.body
      .querySelector('nav.cinder-navigation')
      ?.getAttribute('aria-label');
    expect(barLabel).toBe('Site');
    expect(megaMenuNav().getAttribute('aria-label')).toBe('Products');
    expect(megaMenuNav().getAttribute('aria-label')).not.toBe(barLabel);
  });

  test('in the collapsed mobile layout the MegaMenu lands in the portaled panel', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Harness);
      await setCollapsedMobileLayout(container);
      await fireEvent.click(requiredInstance(container.querySelector('#toggle-btn'), HTMLElement));
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('true');
      await waitForMobilePanelPosition(container);
      expect(getItemsRegion(container).contains(megaMenuNav())).toBe(true);
      expect(megaMenuNav().getAttribute('aria-label')).toBe('Products');
      expect(megaMenuNav().querySelector('[data-cinder-viewport-placement]')).toBeNull();
    });
  });
});

describe('Navigation with a MegaMenu in the collapsed mobile panel', () => {
  async function openMobileMegaMenu(container: HTMLElement) {
    await setCollapsedMobileLayout(container);
    await fireEvent.click(requiredInstance(container.querySelector('#toggle-btn'), HTMLElement));
    await waitForMobilePanelPosition(container);
    const trigger = productsTrigger();
    await fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    return trigger;
  }

  function componentsLink(): HTMLAnchorElement {
    return requiredInstance(
      document.body.querySelector('a[href="#components"]'),
      HTMLAnchorElement,
    );
  }

  test('an unmodified click on a MegaMenu link closes the mobile menu', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Harness);
      await openMobileMegaMenu(container);
      const link = componentsLink();
      link.addEventListener('click', (event) => event.preventDefault());
      await fireEvent.click(link);
      await tick();
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('false');
    });
  });

  test('a modified click on a MegaMenu link leaves the mobile menu open', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Harness);
      await openMobileMegaMenu(container);
      const link = componentsLink();
      link.addEventListener('click', (event) => event.preventDefault());
      await fireEvent.click(link, { metaKey: true });
      await tick();
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('true');
    });
  });

  test('Escape in the collapsed panel closes the MegaMenu, then the mobile menu', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Harness);
      const trigger = await openMobileMegaMenu(container);
      await fireEvent.keyDown(trigger, { key: 'Escape' });
      await tick();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('true');
      await fireEvent.keyDown(trigger, { key: 'Escape' });
      await tick();
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('false');
    });
  });

  test('a bar onkeydown that cancels Escape keeps the menu open over a closed MegaMenu', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Harness, {
        props: { onkeydown: (event: KeyboardEvent) => event.preventDefault() },
      });
      const trigger = await openMobileMegaMenu(container);
      for (const _press of ['closes the MegaMenu', 'is vetoed by the bar']) {
        await fireEvent.keyDown(trigger, { key: 'Escape' });
        await tick();
      }
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('true');
    });
  });

  test('a bar onkeydown that sets returnValue false keeps the menu open too', async () => {
    await withResizeObserver(async () => {
      const { container } = render(Harness, {
        props: {
          onkeydown: (event: KeyboardEvent) => {
            event.returnValue = false;
          },
        },
      });
      const trigger = await openMobileMegaMenu(container);
      for (const _press of ['closes the MegaMenu', 'is vetoed by the bar']) {
        await fireEvent.keyDown(trigger, { key: 'Escape' });
        await tick();
      }
      expect(getItemsRegion(container).getAttribute('data-open')).toBe('true');
    });
  });
});

describe('Navigation with a MegaMenu at desktop width', () => {
  test('Escape closes the open MegaMenu panel and leaves the bar to the next press', async () => {
    const { container } = render(Harness);
    await tick();
    const trigger = productsTrigger();
    await fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    trigger.dispatchEvent(escape);
    await tick();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(escape.defaultPrevented).toBe(true);
    expect(container.querySelector('nav.cinder-navigation')).not.toBeNull();
  });
});

describe('MegaMenu overlay CSS', () => {
  const css = readFileSync(
    new URL('../../../../mega-menu/src/components/mega-menu/mega-menu.css', import.meta.url),
    'utf8',
  );

  test('the overlay rule positions the panel under the trigger row', () => {
    const rule = css.match(/\[data-cinder-viewport-placement='overlay'\]\s*\{([^}]*)\}/)?.[1];
    expect(rule).toMatch(/position:\s*absolute;/);
    expect(rule).toMatch(/inset-block-start:\s*100%;/);
  });

  test('the default viewport rule stays in flow', () => {
    const rule = css.match(/\.cinder-mega-menu__viewport\s*\{([^}]*)\}/)?.[1];
    expect(rule).toBeDefined();
    expect(rule).not.toMatch(/position:/);
  });
});
