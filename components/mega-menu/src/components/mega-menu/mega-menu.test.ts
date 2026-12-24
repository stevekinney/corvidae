/// <reference lib="dom" />
import { expectSharedGroupLabelTypography } from '@lostgradient/component-tooling/test/group-label-typography.test-support.ts';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { default: MegaMenuLocaleTestHarness } =
  await import('./_mega-menu-locale-test-harness.svelte');
const { default: MegaMenu } = await import('./mega-menu.svelte');
const { tick } = await import('svelte');

const megaMenuCss = await Bun.file(new URL('./mega-menu.css', import.meta.url)).text();

afterEach(() => cleanup());

test('rows keep their label inside the pill while the list keeps the label column', () => {
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__link\s*\{[^}]*padding-inline:\s*var\(--cinder-space-3\);/,
  );
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__submenu-trigger\s*\{[^}]*padding-inline:\s*var\(--cinder-space-3\);/,
  );
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__submenu-list\s*\{[^}]*margin-inline:\s*calc\(-1 \* var\(--cinder-space-3\)\);/,
  );
});

test('the inline panel hugs its content instead of spanning the nav', () => {
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__viewport\s*\{[^}]*inline-size:\s*fit-content;[^}]*max-inline-size:\s*min\(48rem,\s*100%\);/,
  );
});

test('Enter and Space toggle an open trigger closed, ArrowDown keeps it open', async () => {
  const { container } = render(MegaMenu, {
    props: {
      label: 'Main',
      items: [{ id: 'a', label: 'Products', sections: [{ id: 's', links: [] }] }],
    },
  });
  const trigger = requiredInstance(container.querySelector('summary'), HTMLElement);
  await fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  await fireEvent.keyDown(trigger, { key: 'Enter' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

test('a press inside the nav that moves focus to nothing does not close the menu', async () => {
  const { container } = render(MegaMenu, {
    props: {
      label: 'Main',
      items: [{ id: 'a', label: 'Products', sections: [{ id: 's', links: [] }] }],
    },
  });
  const trigger = requiredInstance(container.querySelector('summary'), HTMLElement);
  await fireEvent.click(trigger);
  await fireEvent.pointerDown(trigger);
  await fireEvent.focusOut(trigger, { relatedTarget: null });
  await fireEvent.pointerUp(document.body);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  await fireEvent.focusOut(trigger, { relatedTarget: null });
  await tick();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

test('avoids a second active ring', () => {
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__submenu-trigger\[data-active='true'\]\s*\{[^}]*border-color:\s*transparent;/,
  );
});

test('a trigger is typeset as a navigation item and carries a chevron that opens with it', () => {
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__trigger\s*\{[^}]*font-size:\s*var\(--cinder-text-sm\);[^}]*font-weight:\s*var\(--cinder-font-medium\);/,
  );
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__trigger\s*\{[^}]*color:\s*var\(--cinder-text-muted\);/,
  );
  const { container } = render(MegaMenu, {
    props: { label: 'Main', items: [{ id: 'a', label: 'Products', sections: [] }] },
  });
  const trigger = requiredInstance(container.querySelector('summary'), HTMLElement);
  expect(trigger.querySelector('.cinder-mega-menu__chevron')?.getAttribute('aria-hidden')).toBe(
    'true',
  );
  expect(trigger.textContent?.trim()).toBe('Products');
});

test('shares one row rhythm between links and submenu triggers', () => {
  // Both row idioms in a panel (a section's links list and the submenu
  // opener list) must share the same block padding so a link row and a
  // submenu-trigger row read as the same row height within one panel.
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__link\s*\{[^}]*padding-block:\s*var\(--cinder-space-2\);/,
  );
  expect(megaMenuCss).toMatch(
    /\.cinder-mega-menu__submenu-trigger\s*\{[^}]*padding-block:\s*var\(--cinder-space-2\);/,
  );
});

test('active submenu trigger shows fill only, never fill and ring together', () => {
  const activeRuleMatch = megaMenuCss.match(
    /\.cinder-mega-menu__submenu-trigger\[data-active='true'\]\s*\{([^}]*)\}/,
  );
  expect(activeRuleMatch).not.toBeNull();
  const activeRuleBody = activeRuleMatch?.[1] ?? '';
  // The selected tint, not the hover wash: in dark the hover surface is one step from the panel
  // and the active row read as bold text alone (Loupe audit round two, 2026-12-16).
  expect(activeRuleBody).toMatch(/background:\s*var\(--cinder-selected-background\);/);
  expect(activeRuleBody).not.toMatch(/box-shadow/);
  expect(activeRuleBody).not.toMatch(/outline/);
});

const items = [
  {
    id: 'products',
    label: 'Products',
    sections: [
      {
        id: 'core',
        title: 'Core',
        links: [{ id: 'ui', label: 'UI Kit', href: '/ui', description: 'Components and tokens' }],
      },
    ],
    submenu: [
      {
        id: 'frontend',
        label: 'Frontend',
        sections: [
          {
            id: 'fe',
            title: 'Frontend',
            links: [{ id: 'svelte', label: 'Svelte', href: '/svelte' }],
          },
        ],
      },
      {
        id: 'backend',
        label: 'Backend',
        sections: [
          {
            id: 'be',
            title: 'Backend',
            links: [{ id: 'apis', label: 'APIs', href: '/apis' }],
          },
        ],
      },
    ],
  },
  {
    id: 'resources',
    label: 'Resources',
    sections: [
      { id: 'docs', title: 'Docs', links: [{ id: 'guides', label: 'Guides', href: '/guides' }] },
    ],
  },
  {
    id: 'company',
    label: 'Company',
    sections: [
      { id: 'about', title: 'About', links: [{ id: 'team', label: 'Team', href: '/team' }] },
    ],
  },
];

function nextAnimationFrame(): Promise<void> {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

describe('MegaMenu', () => {
  function getTriggerByLabel(container: ParentNode, label: string): HTMLButtonElement {
    const triggers = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__trigger'),
    );
    const trigger = triggers.find((element) => element.textContent?.trim() === label);
    if (!trigger) throw new Error(`Missing trigger: ${label}`);
    return trigger;
  }

  test('renders nav landmark and top-level triggers', () => {
    const { container } = render(MegaMenu, { items, label: 'Primary' });
    const nav = container.querySelector('nav');
    expect(nav).not.toBeNull();
    expect(nav?.getAttribute('aria-label')).toBe('Primary');
    expect(container.textContent).toContain('Products');
    expect(container.textContent).toContain('Resources');
  });

  test('click opens panel content and escape closes it', async () => {
    const { container } = render(MegaMenu, { items });
    const trigger = getTriggerByLabel(container, 'Products');
    await fireEvent.click(trigger);
    expect(container.textContent).toContain('UI Kit');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const panelId = trigger.getAttribute('aria-controls') as string;
    const panel = requiredInstance(container.querySelector(`#${panelId}`), HTMLElement);
    panel.focus();
    await fireEvent.keyDown(panel, { key: 'Escape' });
    expect(container.querySelector(`details[open] #${panelId}`)).toBeNull();
  });

  test('renders a right-facing nested submenu chevron in left-to-right mode', async () => {
    const { container } = render(MegaMenu, { items, dir: 'ltr' });
    await fireEvent.click(getTriggerByLabel(container, 'Products'));
    const trigger = container.querySelector<HTMLButtonElement>(
      '.cinder-mega-menu__submenu-trigger',
    );
    if (!trigger) throw new Error('Missing nested submenu trigger.');
    expect(trigger.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(trigger.querySelector('svg')?.getAttribute('class')).toContain('lucide-chevron-right');
  });

  test('renders a left-facing nested submenu chevron in right-to-left mode', async () => {
    const { container } = render(MegaMenu, { items, dir: 'rtl' });
    await fireEvent.click(getTriggerByLabel(container, 'Products'));
    const trigger = container.querySelector<HTMLButtonElement>(
      '.cinder-mega-menu__submenu-trigger',
    );
    if (!trigger) throw new Error('Missing nested submenu trigger.');
    expect(trigger.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(trigger.querySelector('svg')?.getAttribute('class')).toContain('lucide-chevron-left');
  });

  test('keeps the top-level sections grid while indenting only nested sections', () => {
    const styles = readFileSync(new URL('./mega-menu.css', import.meta.url), 'utf8');

    expect(styles).toContain('.cinder-mega-menu__sections {');
    expect(styles).toContain('.cinder-mega-menu__sub .cinder-mega-menu__sections {');
    expect(styles).toMatch(/\.cinder-mega-menu__indicator\s*\{[^}]*\bleft:\s*0;/s);
    expect(styles).not.toMatch(/\.cinder-mega-menu__indicator\s*\{[^}]*\binset-inline-start:/s);
    expect(styles).toContain('grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));');
    expect(styles).toContain(
      'grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));',
    );
    expect(styles).not.toMatch(
      /@media\s*\(max-width:\s*36rem\)[\s\S]*?\.cinder-mega-menu__sub\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    );
  });

  test('keeps submenu trigger IDs unique for non-BMP labels', async () => {
    const unicodeItems = structuredClone(items);
    unicodeItems[0]!.submenu = [
      { id: '😀', label: 'Smile', sections: [] },
      { id: '😁', label: 'Grin', sections: [] },
    ];
    const { container } = render(MegaMenu, { items: unicodeItems });
    await fireEvent.click(getTriggerByLabel(container, 'Products'));
    const ids = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    ).map((button) => button.id);
    expect(new Set(ids).size).toBe(2);
  });

  test('keeps submenu IDs unique for normalized hash collisions', async () => {
    const collisionItems = [
      {
        ...items[0]!,
        submenu: [
          { id: '!', label: 'First', sections: [] },
          { id: ']', label: 'Second', sections: [] },
        ],
      },
    ];
    const { container } = render(MegaMenu, { items: collisionItems });
    await fireEvent.click(getTriggerByLabel(container, 'Products'));
    const triggers = [...container.querySelectorAll('[id*="submenu-trigger"]')];
    const panels = [...container.querySelectorAll('[id*="submenu-panel"]')];
    expect(new Set(triggers.map((element) => element.id)).size).toBe(triggers.length);
    expect(new Set(panels.map((element) => element.id)).size).toBe(panels.length);
  });

  test('renders independently titled nested sections below top-level section headings', async () => {
    const nestedTitleItems = structuredClone(items);
    nestedTitleItems[0]!.submenu![0]!.sections[0]!.title = 'Frameworks';
    const { container } = render(MegaMenu, { items: nestedTitleItems });

    await fireEvent.click(getTriggerByLabel(container, 'Products'));

    const heading = Array.from(container.querySelectorAll('h4')).find(
      (element) => element.textContent === 'Frameworks',
    );
    expect(heading).not.toBeUndefined();
    expect(heading?.classList.contains('cinder-group-label')).toBe(true);
    expect(container.querySelector('h3.cinder-group-label')?.textContent).toBe('Core');
    expectSharedGroupLabelTypography(megaMenuCss, 'cinder-mega-menu__section-title');
  });

  test('arrow navigation moves focus between top-level triggers', async () => {
    const { container } = render(MegaMenu, { items });
    const first = getTriggerByLabel(container, 'Products');
    const second = getTriggerByLabel(container, 'Resources');
    first.focus();
    await fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
  });

  test('activating another trigger moves the open panel to it, and activating the open one closes it', async () => {
    const { container } = render(MegaMenu, { items });
    const products = getTriggerByLabel(container, 'Products');
    const resources = getTriggerByLabel(container, 'Resources');

    await fireEvent.click(products);
    expect(products.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.click(resources);
    expect(resources.getAttribute('aria-expanded')).toBe('true');
    expect(products.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(resources);
    expect(resources.getAttribute('aria-expanded')).toBe('false');
  });

  test('the overlay panel floor never exceeds the viewport cap, so it fits a 320px screen', () => {
    expect(megaMenuCss).toContain(
      'min-inline-size: min(20rem, calc(100vw - 2 * var(--cinder-space-4)));',
    );
  });

  test('the submenu rows are not capped, so they fill the panel when the flyout wraps beneath', () => {
    const rule = megaMenuCss.match(
      /\.cinder-mega-menu__sub\s*>\s*\.cinder-mega-menu__submenu-list\s*\{[^}]*\}/,
    )?.[0];
    expect(rule).toContain('flex: 1 1 10rem;');
    expect(rule).not.toContain('max-inline-size');
  });

  test('the submenu flyout wraps beneath its list instead of squeezing beside it', () => {
    expect(megaMenuCss).toMatch(
      /\.cinder-mega-menu__sub\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/s,
    );
  });

  test('shadow-root keyboard navigation resolves focus targets inside the component root', async () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    document.body.append(host);
    const view = render(MegaMenu, { target: shadow, props: { items } });

    try {
      const products = getTriggerByLabel(shadow, 'Products');
      const resources = getTriggerByLabel(shadow, 'Resources');
      products.focus();
      await fireEvent.keyDown(products, { key: 'ArrowRight' });
      expect(shadow.activeElement).toBe(resources);

      products.focus();
      await fireEvent.keyDown(products, { key: 'ArrowDown' });
      const uiKit = shadow.querySelector<HTMLAnchorElement>('a[href="/ui"]');
      if (!uiKit) throw new Error('Missing panel link.');
      expect(shadow.activeElement).toBe(uiKit);

      const frontend = Array.from(
        shadow.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
      ).find((trigger) => trigger.textContent?.trim() === 'Frontend');
      const backend = Array.from(
        shadow.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
      ).find((trigger) => trigger.textContent?.trim() === 'Backend');
      if (!frontend || !backend) throw new Error('Missing nested submenu triggers.');

      frontend.focus();
      await fireEvent.keyDown(frontend, { key: 'ArrowDown' });
      expect(shadow.activeElement).toBe(backend);

      await fireEvent.keyDown(backend, { key: 'ArrowRight' });
      const apis = shadow.querySelector<HTMLAnchorElement>('a[href="/apis"]');
      if (!apis) throw new Error('Missing nested submenu link.');
      expect(shadow.activeElement).toBe(apis);

      await fireEvent.keyDown(apis, { key: 'ArrowLeft' });
      expect(shadow.activeElement).toBe(backend);

      await fireEvent.keyDown(backend, { key: 'Escape' });
      await Promise.resolve();
      expect(shadow.querySelector('details[open] .cinder-mega-menu__content')).toBeNull();
      expect(shadow.activeElement).toBe(products);
    } finally {
      view.unmount();
      host.remove();
    }
  });

  test('arrow keys enter, traverse, and leave a nested submenu', async () => {
    const { container } = render(MegaMenu, { items });
    const products = getTriggerByLabel(container, 'Products');
    products.focus();

    await fireEvent.keyDown(products, { key: 'ArrowDown' });

    const uiKit = container.querySelector<HTMLAnchorElement>('a[href="/ui"]');
    expect(document.activeElement).toBe(uiKit);

    const frontend = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    ).find((trigger) => trigger.textContent?.trim() === 'Frontend');
    const backend = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    ).find((trigger) => trigger.textContent?.trim() === 'Backend');
    if (!frontend || !backend) throw new Error('Missing nested submenu triggers.');

    frontend.focus();
    expect(frontend.getAttribute('aria-expanded')).toBe('true');
    expect(frontend.getAttribute('aria-controls')).not.toBeNull();

    await fireEvent.keyDown(frontend, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(backend);
    expect(backend.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.keyDown(backend, { key: 'ArrowRight' });
    const apis = container.querySelector<HTMLAnchorElement>('a[href="/apis"]');
    expect(document.activeElement).toBe(apis);

    if (!apis) throw new Error('Missing nested submenu link.');
    await fireEvent.keyDown(apis, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(backend);

    await fireEvent.keyDown(backend, { key: 'Escape' });
    await Promise.resolve();
    expect(container.querySelector('details[open] .cinder-mega-menu__content')).toBeNull();
    expect(document.activeElement).toBe(products);
  });

  test('does not consume modified nested horizontal-arrow shortcuts', async () => {
    const { container } = render(MegaMenu, { items });
    const products = getTriggerByLabel(container, 'Products');
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowDown' });

    const frontend = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    ).find((trigger) => trigger.textContent?.trim() === 'Frontend');
    if (!frontend) throw new Error('Missing nested submenu trigger.');
    frontend.focus();

    for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        [modifier]: true,
        bubbles: true,
        cancelable: true,
      });
      frontend.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(frontend);
    }

    await fireEvent.keyDown(frontend, { key: 'ArrowRight' });
    const svelteLink = container.querySelector<HTMLAnchorElement>('a[href="/svelte"]');
    if (!svelteLink) throw new Error('Missing nested submenu link.');
    expect(document.activeElement).toBe(svelteLink);

    for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        [modifier]: true,
        bubbles: true,
        cancelable: true,
      });
      svelteLink.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(svelteLink);
    }
  });

  test('does not consume modified Home and End shortcuts in nested submenus', async () => {
    const { container } = render(MegaMenu, { items });
    const products = getTriggerByLabel(container, 'Products');
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowDown' });

    const triggers = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    );
    const backend = triggers.find((trigger) => trigger.textContent?.trim() === 'Backend');
    if (!backend) throw new Error('Missing nested submenu trigger.');
    backend.focus();

    for (const key of ['Home', 'End'] as const) {
      for (const modifier of ['altKey', 'ctrlKey', 'metaKey'] as const) {
        const event = new KeyboardEvent('keydown', {
          key,
          [modifier]: true,
          bubbles: true,
          cancelable: true,
        });
        backend.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(backend);
      }
    }
  });

  test('mirrors nested submenu enter and return arrows in right-to-left direction', async () => {
    const { container } = render(MegaMenu, { items, dir: 'rtl' });
    const products = getTriggerByLabel(container, 'Products');
    products.focus();

    await fireEvent.keyDown(products, { key: 'ArrowDown' });
    const frontend = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    ).find((trigger) => trigger.textContent?.trim() === 'Frontend');
    if (!frontend) throw new Error('Missing nested submenu trigger.');

    await fireEvent.keyDown(frontend, { key: 'ArrowLeft' });
    const svelteLink = container.querySelector<HTMLAnchorElement>('a[href="/svelte"]');
    expect(document.activeElement).toBe(svelteLink);

    if (!svelteLink) throw new Error('Missing nested submenu link.');
    await fireEvent.keyDown(svelteLink, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(frontend);
  });

  test('inherits nested submenu direction from LocaleProvider', async () => {
    const { container } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'rtl',
    });
    const products = getTriggerByLabel(container, 'Products');
    expect(container.querySelector('nav')?.getAttribute('dir')).toBe('rtl');
    products.focus();

    await fireEvent.keyDown(products, { key: 'ArrowDown' });
    const frontend = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__submenu-trigger'),
    ).find((trigger) => trigger.textContent?.trim() === 'Frontend');
    if (!frontend) throw new Error('Missing nested submenu trigger.');

    await fireEvent.keyDown(frontend, { key: 'ArrowLeft' });
    const svelteLink = container.querySelector<HTMLAnchorElement>('a[href="/svelte"]');
    expect(document.activeElement).toBe(svelteLink);

    if (!svelteLink) throw new Error('Missing nested submenu link.');
    await fireEvent.keyDown(svelteLink, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(frontend);
  });

  test('mirrors top-level arrow navigation inherited from LocaleProvider', async () => {
    const { container } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'rtl',
    });
    const products = getTriggerByLabel(container, 'Products');
    const resources = getTriggerByLabel(container, 'Resources');
    products.focus();

    await fireEvent.keyDown(products, { key: 'ArrowLeft' });

    expect(document.activeElement).toBe(resources);
  });

  test('mirrors panel motion direction for right-to-left provider navigation', async () => {
    const { container } = render(MegaMenu, { items, dir: 'rtl' });
    const triggers = container.querySelectorAll<HTMLButtonElement>('.cinder-mega-menu__trigger');
    const first = triggers[0];
    const second = triggers[1];
    if (!first || !second) throw new Error('Missing top-level triggers.');
    first.click();
    await Promise.resolve();
    second.click();
    await Promise.resolve();
    expect(
      container
        .querySelector('details[open] .cinder-mega-menu__content')
        ?.getAttribute('data-motion'),
    ).toBe('from-start');
  });

  test('prefers a nearer DOM direction over LocaleProvider direction', async () => {
    const { container } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'rtl',
      localDirection: 'ltr',
    });
    const nav = container.querySelector('nav');
    const products = getTriggerByLabel(container, 'Products');
    const resources = getTriggerByLabel(container, 'Resources');

    expect(nav?.getAttribute('dir')).toBe('ltr');
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(resources);
  });

  test("prefers the menu's own CSS direction over LocaleProvider direction", async () => {
    const { container } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'rtl',
      menuStyle: 'direction: ltr',
    });
    const products = getTriggerByLabel(container, 'Products');
    const resources = getTriggerByLabel(container, 'Resources');

    expect(container.querySelector('nav')?.getAttribute('dir')).toBe('ltr');
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(resources);
  });

  test('re-resolves responsive CSS direction after resize', async () => {
    const { container } = render(MegaMenuLocaleTestHarness, { items, direction: 'rtl' });
    const nav = container.querySelector('nav');
    const products = getTriggerByLabel(container, 'Products');
    const resources = getTriggerByLabel(container, 'Resources');
    if (!nav) throw new Error('Missing menu nav.');
    nav.style.direction = 'rtl';
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(resources);

    nav.style.direction = 'ltr';
    await fireEvent(window, new Event('resize'));
    // The resize handler now coalesces its directionRevision bump through
    // requestAnimationFrame (#1186 row 4a), so the re-resolved direction is
    // only visible after a frame elapses.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(resources);
  });

  test('does not recreate ResizeObserver after its initial delivery', async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    class StubResizeObserver {
      static instances: StubResizeObserver[] = [];
      readonly observed: Element[] = [];
      constructor(private readonly callback: ResizeObserverCallback) {
        StubResizeObserver.instances.push(this);
      }
      observe(element: Element) {
        this.observed.push(element);
      }
      disconnect() {}
      deliver() {
        this.callback([], this as unknown as ResizeObserver);
      }
    }
    globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
    try {
      const { container } = render(MegaMenuLocaleTestHarness, { items, direction: 'rtl' });
      // The ancestor-chain ResizeObserver is only attached while a menu item
      // is open (#1186 row 4b) — open one before it can exist to observe.
      // Opening the panel also mutates navElement's childList, which the
      // unrelated direction-chain MutationObserver picks up and reacts to
      // asynchronously — let that settle before taking the baseline count,
      // so this test isolates "does delivering a resize recreate the
      // observer" from that unrelated direction-tracking churn.
      await fireEvent.click(getTriggerByLabel(container, 'Products'));
      await nextAnimationFrame();
      const instanceCountBeforeDelivery = StubResizeObserver.instances.length;
      expect(instanceCountBeforeDelivery).toBeGreaterThan(0);
      const observer = StubResizeObserver.instances.at(-1);
      observer?.deliver();
      await nextAnimationFrame();
      expect(StubResizeObserver.instances).toHaveLength(instanceCountBeforeDelivery);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  test('observes the composed shadow-host ancestor chain', async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    class ChainResizeObserver {
      static last: ChainResizeObserver | undefined;
      readonly observed: Element[] = [];
      constructor() {
        ChainResizeObserver.last = this;
      }
      observe(element: Element) {
        this.observed.push(element);
      }
      disconnect() {}
    }
    globalThis.ResizeObserver = ChainResizeObserver as unknown as typeof ResizeObserver;
    try {
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'open' });
      document.body.append(host);
      const view = render(MegaMenu, { target: shadow, props: { items } });
      // The ancestor-chain ResizeObserver is only attached while a menu item
      // is open (#1186 row 4b) — open one before it can exist to observe.
      await fireEvent.click(getTriggerByLabel(shadow, 'Products'));
      // load-proof: the observer attaches in a Svelte effect that the click's own tick has already flushed, so only microtasks are pending
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(ChainResizeObserver.last?.observed).toContain(host);
      view.unmount();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  test('focus state changes re-resolve direction for keyboard navigation', async () => {
    const originalWindowGetComputedStyle = window.getComputedStyle;
    const originalGlobalGetComputedStyle = globalThis.getComputedStyle;
    let focused = false;
    const style = document.createElement('style');
    style.textContent = '.cinder-mega-menu { direction: ltr; }';
    document.head.append(style);
    const getComputedStyleOverride = ((target: Element) => {
      const computed = originalWindowGetComputedStyle(target);
      if (target.matches('nav'))
        return new Proxy(computed, {
          get(declaration, key) {
            return key === 'direction'
              ? focused
                ? 'ltr'
                : 'rtl'
              : Reflect.get(declaration, key, declaration);
          },
        });
      return computed;
    }) as typeof window.getComputedStyle;
    window.getComputedStyle = getComputedStyleOverride;
    globalThis.getComputedStyle = getComputedStyleOverride;
    try {
      const { container } = render(MegaMenuLocaleTestHarness, { items, direction: 'rtl' });
      const products = getTriggerByLabel(container, 'Products');
      const resources = getTriggerByLabel(container, 'Resources');
      products.focus();
      focused = true;
      await fireEvent.focusIn(products);
      // The focusin handler recomputes direction on the next animation frame.
      await waitFor(() => expect(container.querySelector('nav')?.getAttribute('dir')).toBe('ltr'));
      await fireEvent.keyDown(products, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(resources);
    } finally {
      style.remove();
      window.getComputedStyle = originalWindowGetComputedStyle;
      globalThis.getComputedStyle = originalGlobalGetComputedStyle;
    }
  });

  test('re-resolves direction on media-query changes and cleans up on unmount', async () => {
    const originalMatchMedia = globalThis.matchMedia;
    const listeners = new Set<EventListener>();
    let matches = false;
    const mediaQuery = {
      get matches() {
        return matches;
      },
      media: '(prefers-color-scheme: dark)',
      addEventListener: (_type: string, listener: EventListener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: EventListener) => listeners.delete(listener),
    } as unknown as MediaQueryList;
    globalThis.matchMedia = () => mediaQuery;
    const style = document.createElement('style');
    style.textContent =
      '@media (prefers-color-scheme: dark) { .cinder-mega-menu { direction: ltr; } }';
    document.head.append(style);
    const view = render(MegaMenuLocaleTestHarness, { items, direction: 'rtl' });
    try {
      await waitFor(() => expect(listeners.size).toBeGreaterThan(0));
      const products = getTriggerByLabel(view.container, 'Products');
      const resources = getTriggerByLabel(view.container, 'Resources');
      products.focus();
      await fireEvent.keyDown(products, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(resources);
      matches = true;
      for (const listener of listeners) listener(new Event('change'));
      // The media-query listener recomputes direction on the next animation frame.
      await waitFor(() =>
        expect(view.container.querySelector('nav')?.getAttribute('dir')).toBe('ltr'),
      );
      products.focus();
      await fireEvent.keyDown(products, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(resources);
    } finally {
      view.unmount();
      expect(listeners.size).toBe(0);
      style.remove();
      globalThis.matchMedia = originalMatchMedia;
    }
  });

  test('restamps inherited direction after an ancestor mutation', async () => {
    const { container } = render(MegaMenuLocaleTestHarness, { items, direction: 'rtl' });
    const nav = container.querySelector('nav');
    const ancestor = nav?.parentElement;
    if (!nav || !ancestor) throw new Error('Missing menu ancestor.');
    expect(nav.getAttribute('dir')).toBe('rtl');
    ancestor.setAttribute('dir', 'ltr');
    // observeTextDirection's MutationObserver delivers records as a microtask in happy-dom (see
    // MutationObserverListener#report), and the direction-chain effect coalesces its
    // directionRevision bump onto requestAnimationFrame (#1186 row 4a). Draining microtasks
    // delivers the records and registers that frame callback; the frame wait then runs after it.
    // load-proof: happy-dom's MutationObserver delivers records as a microtask, and the frame wait below covers the frame-coalesced restamp
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextAnimationFrame();
    expect(nav.getAttribute('dir')).toBe('ltr');
  });

  test('resolves an explicit auto direction before an ancestor direction', async () => {
    const originalWindowGetComputedStyle = window.getComputedStyle;
    const originalGlobalGetComputedStyle = globalThis.getComputedStyle;
    const getComputedStyleOverride = ((target: Element) => {
      const style = originalWindowGetComputedStyle(target);
      if (target instanceof HTMLElement && target.matches('nav[dir="auto"]')) {
        return new Proxy(style, {
          get(declaration, key) {
            return key === 'direction' ? 'rtl' : Reflect.get(declaration, key, declaration);
          },
        });
      }
      return style;
    }) as typeof window.getComputedStyle;
    window.getComputedStyle = getComputedStyleOverride;
    globalThis.getComputedStyle = getComputedStyleOverride;

    try {
      const { container } = render(MegaMenuLocaleTestHarness, {
        items,
        direction: 'ltr',
        menuDirection: 'auto',
      });
      const products = getTriggerByLabel(container, 'Products');
      const resources = getTriggerByLabel(container, 'Resources');

      products.focus();
      await fireEvent.keyDown(products, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(resources);
    } finally {
      window.getComputedStyle = originalWindowGetComputedStyle;
      globalThis.getComputedStyle = originalGlobalGetComputedStyle;
    }
  });

  test('preserves an explicit menu direction over LocaleProvider direction', () => {
    const { container } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'rtl',
      menuDirection: 'ltr',
    });

    expect(container.querySelector('nav')?.getAttribute('dir')).toBe('ltr');
  });

  test('traverses in the explicit direction inside an opposite-direction ancestor', async () => {
    const { container } = render(MegaMenu, { items, dir: 'ltr' });
    const ancestor = document.createElement('div');
    ancestor.dir = 'rtl';
    const menu = requiredInstance(container.firstElementChild, HTMLElement);
    ancestor.append(menu);
    document.body.append(ancestor);
    const first = getTriggerByLabel(menu, 'Products');
    const second = getTriggerByLabel(menu, 'Resources');
    first.focus();
    await fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
    ancestor.remove();
  });

  test('traverses in the explicit direction when an rtl ancestor exists at mount time', async () => {
    // With the ancestor present *before* mount (rather than reparented in
    // afterward, which never triggers the MutationObserver and leaves
    // `resolvedDirection` at its stale mount-time value either way), this
    // discriminates: with 3 items, forward (LTR) and backward-wrap (RTL)
    // from index 0 land on different items ("Resources" vs "Company").
    const ancestor = document.createElement('div');
    ancestor.dir = 'rtl';
    document.body.append(ancestor);
    const { container } = render(MegaMenu, { target: ancestor, props: { items, dir: 'ltr' } });
    const first = getTriggerByLabel(container, 'Products');
    const second = getTriggerByLabel(container, 'Resources');
    first.focus();
    await fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
    ancestor.remove();
  });

  test('uses effective CSS direction when an explicit dir prop is overridden', async () => {
    const { container } = render(MegaMenu, { items, dir: 'rtl', style: 'direction: ltr' });
    const first = getTriggerByLabel(container, 'Products');
    const second = getTriggerByLabel(container, 'Resources');
    first.focus();
    await fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
  });

  test('updates explicit direction after a class or style mutation', async () => {
    const { container } = render(MegaMenu, { items, dir: 'rtl' });
    const menu = container.querySelector<HTMLElement>('.cinder-mega-menu');
    const first = getTriggerByLabel(container, 'Products');
    const second = getTriggerByLabel(container, 'Resources');
    if (!menu) throw new Error('Missing menu element.');
    menu.style.direction = 'ltr';
    // The mutation is observed asynchronously: retry the key until the new direction has applied.
    await waitFor(async () => {
      first.focus();
      await fireEvent.keyDown(first, { key: 'ArrowRight' });
      expect(document.activeElement === second).toBe(true);
    });
  });

  test('repositions an open indicator after the resolved direction changes', async () => {
    const { container, rerender } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'ltr',
    });
    const nav = container.querySelector<HTMLElement>('nav');
    const products = getTriggerByLabel(container, 'Products');
    const indicator = container.querySelector<HTMLElement>('.cinder-mega-menu__indicator');
    if (!nav || !indicator) throw new Error('Missing MegaMenu indicator fixture.');

    nav.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
    products.getBoundingClientRect = () =>
      ({
        left: nav.getAttribute('dir') === 'rtl' ? 200 : 20,
        width: 80,
      }) as DOMRect;

    await fireEvent.click(products);
    await waitFor(() => expect(indicator.style.transform).toBe('translateX(20px)'));

    await rerender({ items, direction: 'rtl' });

    await waitFor(() => expect(nav.getAttribute('dir')).toBe('rtl'));
    await waitFor(() => expect(indicator.style.transform).toBe('translateX(200px)'));
  });

  test('updates from provider right-to-left back to left-to-right', async () => {
    const { container, rerender } = render(MegaMenuLocaleTestHarness, {
      items,
      direction: 'rtl',
    });
    const products = getTriggerByLabel(container, 'Products');
    const resources = getTriggerByLabel(container, 'Resources');
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(resources);

    await rerender({ items, direction: 'ltr' });
    products.focus();
    await fireEvent.keyDown(products, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(resources);
  });

  test('closes stale open menu state when the current item is removed', async () => {
    const { container, rerender } = render(MegaMenu, { items });
    const products = getTriggerByLabel(container, 'Products');
    await fireEvent.click(products);
    expect(products.getAttribute('aria-expanded')).toBe('true');

    await rerender({ items: items.filter((item) => item.id !== 'products') });

    const resources = getTriggerByLabel(container, 'Resources');
    expect(resources.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('details[open] .cinder-mega-menu__content')).toBeNull();
  });

  test('coalesces resize, focus, and direction-chain triggers into one recompute per frame (#1186 row 4a)', async () => {
    const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
    const frameCallbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
      const id = nextFrameId;
      nextFrameId += 1;
      frameCallbacks.set(id, callback);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      frameCallbacks.delete(id);
    };
    async function flushOneFrame() {
      const callbacks = Array.from(frameCallbacks.values());
      frameCallbacks.clear();
      for (const callback of callbacks) callback(performance.now());
      await tick();
    }

    try {
      const { container } = render(MegaMenu, { items });
      const trigger = getTriggerByLabel(container, 'Products');
      const otherTrigger = getTriggerByLabel(container, 'Resources');
      // Open a menu item so updateIndicator is not short-circuited by its
      // own `!openItemId` early return.
      await fireEvent.click(trigger);
      await flushOneFrame();
      await flushOneFrame();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      const getComputedStyleSpy = spyOn(globalThis, 'getComputedStyle');
      const getBoundingClientRectSpy = spyOn(HTMLElement.prototype, 'getBoundingClientRect');

      window.dispatchEvent(new Event('resize'));
      await fireEvent.focusIn(trigger);
      // A relatedTarget still inside the nav keeps the menu open — a bare
      // focusOut with no relatedTarget would trip onRootFocusOut's
      // close-on-blur handling and close the menu before the frame flushes.
      await fireEvent.focusOut(trigger, { relatedTarget: otherTrigger });

      // No recompute until a frame is flushed, no matter how many of the
      // three independent trigger sources fired synchronously.
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);
      expect(getBoundingClientRectSpy).toHaveBeenCalledTimes(0);

      await flushOneFrame();

      const computedStyleCallsAfterOneFrame = getComputedStyleSpy.mock.calls.length;
      const boundingRectCallsAfterOneFrame = getBoundingClientRectSpy.mock.calls.length;
      expect(computedStyleCallsAfterOneFrame).toBeGreaterThan(0);
      expect(boundingRectCallsAfterOneFrame).toBeGreaterThan(0);

      getComputedStyleSpy.mockClear();
      getBoundingClientRectSpy.mockClear();

      // A further burst of the same three sources after the frame settles
      // must again coalesce to the SAME fixed per-frame cost, not grow —
      // proving liveness (it recomputes again) and coalescing (the second
      // burst costs the same as the first), independent of the exact
      // per-frame constant.
      window.dispatchEvent(new Event('resize'));
      await fireEvent.focusIn(trigger);
      await fireEvent.focusOut(trigger, { relatedTarget: otherTrigger });
      await flushOneFrame();

      expect(getComputedStyleSpy).toHaveBeenCalledTimes(computedStyleCallsAfterOneFrame);
      expect(getBoundingClientRectSpy).toHaveBeenCalledTimes(boundingRectCallsAfterOneFrame);

      getComputedStyleSpy.mockRestore();
      getBoundingClientRectSpy.mockRestore();
    } finally {
      globalThis.requestAnimationFrame = originalRequestAnimationFrame;
      globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    }
  });

  test('observes the ancestor chain only while a menu item is open (#1186 row 4b)', async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    class SpyResizeObserver {
      static observeCalls = 0;
      static disconnectCalls = 0;
      observe() {
        SpyResizeObserver.observeCalls += 1;
      }
      unobserve() {}
      disconnect() {
        SpyResizeObserver.disconnectCalls += 1;
      }
    }
    globalThis.ResizeObserver = SpyResizeObserver;
    try {
      const { container } = render(MegaMenu, { items });
      // load-proof: negative window, nothing is open at mount so no observer may exist whatever the turn count
      await new Promise((resolve) => setTimeout(resolve, 0));

      // No menu item is open at mount — the ancestor chain must not be
      // observed at all.
      expect(SpyResizeObserver.observeCalls).toBe(0);

      const trigger = getTriggerByLabel(container, 'Products');
      await fireEvent.click(trigger);
      // load-proof: the observer attaches in a Svelte effect that the click's own tick has already flushed, so only microtasks are pending
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Opening an item attaches the observer across the ancestor chain.
      expect(SpyResizeObserver.observeCalls).toBeGreaterThan(0);

      await fireEvent.click(trigger);
      // load-proof: the observer is disconnected by a Svelte effect cleanup that the click's own tick has already flushed, so only microtasks are pending
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Closing it disconnects the observer.
      expect(SpyResizeObserver.disconnectCalls).toBeGreaterThan(0);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});

const placementItems = [
  {
    id: 'products',
    label: 'Products',
    sections: [
      {
        id: 'platform',
        title: 'Platform',
        links: [{ id: 'components', label: 'Components', href: '/components' }],
      },
    ],
  },
  {
    id: 'resources',
    label: 'Resources',
    sections: [{ id: 'learn', links: [{ id: 'docs', label: 'Docs', href: '/docs' }] }],
  },
];

describe('MegaMenu viewportPlacement', () => {
  test('default and inline leave no placement attribute on the open viewport', async () => {
    for (const props of [{}, { viewportPlacement: 'inline' as const }]) {
      const { container } = render(MegaMenu, { items: placementItems, ...props });
      await fireEvent.click(requiredInstance(container.querySelector('summary'), HTMLElement));
      const viewport = requiredInstance(
        container.querySelector('.cinder-mega-menu__viewport'),
        HTMLElement,
      );
      expect(viewport.hasAttribute('data-cinder-viewport-placement')).toBe(false);
      cleanup();
    }
  });

  test('overlay sets the attribute when open, including without the viewport class', async () => {
    for (const viewportVisible of [true, false]) {
      const { container } = render(MegaMenu, {
        items: placementItems,
        viewportPlacement: 'overlay',
        viewportVisible,
      });
      expect(container.querySelector('details[open] [data-cinder-viewport-placement]')).toBeNull();
      await fireEvent.click(requiredInstance(container.querySelector('summary'), HTMLElement));
      const wrapper = container.querySelector('details[open] [data-cinder-viewport-placement]');
      expect(wrapper?.getAttribute('data-cinder-viewport-placement')).toBe('overlay');
      expect(wrapper?.classList.contains('cinder-mega-menu__viewport')).toBe(viewportVisible);
      cleanup();
    }
  });

  test('an unknown value behaves as inline', async () => {
    const { container } = render(MegaMenu, {
      items: placementItems,
      viewportPlacement: 'floating' as never,
    });
    await fireEvent.click(requiredInstance(container.querySelector('summary'), HTMLElement));
    expect(container.querySelector('[data-cinder-viewport-placement]')).toBeNull();
  });

  for (const viewportPlacement of ['inline', 'overlay'] as const) {
    test(`${viewportPlacement} keeps the disclosure behaviour`, async () => {
      const { container } = render(MegaMenu, { items: placementItems, viewportPlacement });
      const trigger = requiredInstance(container.querySelector('summary'), HTMLElement);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(trigger.hasAttribute('aria-controls')).toBe(false);

      await fireEvent.click(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const panelId = trigger.getAttribute('aria-controls') ?? '';
      expect(container.querySelector(`[id="${panelId}"]`)).not.toBeNull();

      trigger.focus();
      await fireEvent.keyDown(trigger, { key: 'Escape' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);

      await fireEvent.click(trigger);
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();
      await fireEvent.focusOut(trigger, { relatedTarget: outside });
      await tick();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      outside.remove();
    });
  }
});
