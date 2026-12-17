/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render, screen } = await import('@testing-library/svelte');
const { default: ContactMethods } = await import('./contact-methods.svelte');
const { default: Mail } = await import('@lucide/svelte/icons/mail');
const { default: MapPin } = await import('@lucide/svelte/icons/map-pin');
const { default: Phone } = await import('@lucide/svelte/icons/phone');

afterEach(() => cleanup());

const ITEMS = [
  {
    id: 'email',
    icon: Mail,
    title: 'Email',
    description: 'We answer within a day.',
    value: 'hello@example.com',
    href: 'mailto:hello@example.com',
  },
  { id: 'office', icon: MapPin, title: 'Office', value: '100 Market Street' },
  { id: 'phone', icon: Phone, title: 'Phone', value: '+1 555 0100', href: 'tel:+15550100' },
];

describe('ContactMethods', () => {
  test('is a list with an item and a level-three heading per method', () => {
    render(ContactMethods, { items: ITEMS });
    expect(screen.getByRole('list')).not.toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(['Email', 'Office', 'Phone']);
  });

  test('honours headingLevel and falls back to three for an untyped value', () => {
    render(ContactMethods, { items: ITEMS, headingLevel: 2 });
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(3);
    cleanup();
    const untyped = render(ContactMethods, { items: ITEMS, ...JSON.parse('{"headingLevel":9}') });
    expect(untyped.container.querySelectorAll('h3')).toHaveLength(3);
    expect(untyped.container.querySelector('h9')).toBeNull();
  });

  test('links a value that has an href and leaves another as plain text', () => {
    render(ContactMethods, { items: ITEMS });
    expect(screen.getByRole('link', { name: 'hello@example.com' }).getAttribute('href')).toBe(
      'mailto:hello@example.com',
    );
    expect(screen.getByRole('link', { name: '+1 555 0100' }).getAttribute('href')).toBe(
      'tel:+15550100',
    );
    expect(screen.queryByRole('link', { name: '100 Market Street' })).toBeNull();
    expect(screen.getByText('100 Market Street')).not.toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  test('has the linked values as the only tab stops, in item order', () => {
    const { container } = render(ContactMethods, { items: ITEMS });
    // happy-dom has no tab navigation, so read the tab order from the document.
    const stops = [...container.querySelectorAll('a, button, [tabindex]')];
    expect(stops.map((stop) => stop.getAttribute('href'))).toEqual([
      'mailto:hello@example.com',
      'tel:+15550100',
    ]);
  });

  test('draws a description only when given, and hides the icon from assistive technology', () => {
    const { container } = render(ContactMethods, { items: ITEMS });
    expect(container.querySelectorAll('.cinder-contact-methods__description')).toHaveLength(1);
    const tiles = container.querySelectorAll('.cinder-contact-methods__icon');
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) {
      expect(tile.getAttribute('aria-hidden')).toBe('true');
      expect(tile.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
  });

  test('draws each tile as a medium accent FeaturedIcon', () => {
    const { container } = render(ContactMethods, { items: ITEMS });
    const tiles = container.querySelectorAll('.cinder-contact-methods__icon');
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) {
      expect(tile.classList.contains('cinder-featured-icon')).toBe(true);
      expect(tile.getAttribute('data-cinder-tone')).toBe('accent');
      expect(tile.getAttribute('data-cinder-size')).toBe('md');
    }
  });

  test('draws no tile for an item whose icon is missing, and still draws its text', () => {
    const { container } = render(ContactMethods, {
      items: JSON.parse('[{"id":"email","title":"Email","value":"hello@example.com"}]'),
    });
    expect(container.querySelector('.cinder-contact-methods__icon')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Email' })).not.toBeNull();
    expect(screen.getByText('hello@example.com')).not.toBeNull();
  });

  test('draws nothing with no items', () => {
    const { container } = render(ContactMethods, { items: [] });
    expect(container.querySelector('.cinder-contact-methods')).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
  });

  test('marks the grid layout and treats any other layout as a list', () => {
    const grid = render(ContactMethods, { items: ITEMS, layout: 'grid' });
    expect(
      grid.container.querySelector('.cinder-contact-methods')?.getAttribute('data-cinder-layout'),
    ).toBe('grid');
    cleanup();
    const list = render(ContactMethods, { items: ITEMS });
    expect(
      list.container.querySelector('.cinder-contact-methods')?.hasAttribute('data-cinder-layout'),
    ).toBe(false);
    cleanup();
    const untyped = render(ContactMethods, { items: ITEMS, ...JSON.parse('{"layout":"columns"}') });
    expect(
      untyped.container
        .querySelector('.cinder-contact-methods')
        ?.hasAttribute('data-cinder-layout'),
    ).toBe(false);
  });

  test('keeps the first of a repeated id and warns once', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    render(ContactMethods, { items: [ITEMS[0]!, { ...ITEMS[1]!, id: 'email' }] });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByText('Office')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test('passes class and rest attributes to the root', () => {
    render(ContactMethods, { items: ITEMS, class: 'mine', 'data-testid': 'root' });
    const root = screen.getByTestId('root');
    expect(root.className).toContain('cinder-contact-methods');
    expect(root.className).toContain('mine');
  });
});

describe('ContactMethods value styling', () => {
  const css = Bun.file(new URL('./contact-methods.css', import.meta.url)).text();

  test('a value reads at regular weight and breaks at balanced lines', async () => {
    const source = await css;
    const rule = source.slice(source.indexOf('.cinder-contact-methods__value {'));
    const declarations = rule.slice(0, rule.indexOf('}'));
    expect(declarations).toContain('font-weight: var(--cinder-font-normal)');
    expect(declarations).toContain('text-wrap: balance');
  });

  test('a grid column keeps room for a full address at four columns', async () => {
    const source = await css;
    expect(source).toContain('minmax(min(18rem, 100%), 1fr)');
  });
});

test('the text column breaks a long word inside itself so it never overflows at 320px', async () => {
  const css = await Bun.file(new URL('./contact-methods.css', import.meta.url)).text();
  const start = css.indexOf('.cinder-contact-methods__text {');
  expect(start).toBeGreaterThan(-1);
  expect(css.slice(start, css.indexOf('}', start))).toContain('overflow-wrap: anywhere;');
});
