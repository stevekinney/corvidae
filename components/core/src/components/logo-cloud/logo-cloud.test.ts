/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: LogoCloud } = await import('./logo-cloud.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const { createRawSnippet } = await import('svelte');

afterEach(() => cleanup());

const logos = [
  { id: 'quillmark', src: 'data:,quillmark', alt: 'Quillmark', width: 120, height: 40 },
  { id: 'harborline', src: 'data:,harborline', alt: 'Harborline', href: '/customers/harborline' },
  { id: 'fernwood', src: 'data:,fernwood', alt: 'Fernwood' },
];

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('LogoCloud', () => {
  test('is a list with one item per logo, each image named by the company', () => {
    const { container } = render(LogoCloud, { logos });
    const items = container.querySelectorAll('ul > li');
    expect(items.length).toBe(3);
    expect([...container.querySelectorAll('img')].map((image) => image.alt)).toEqual([
      'Quillmark',
      'Harborline',
      'Fernwood',
    ]);
  });

  test('forwards the intrinsic size, and omits it for a logo without one', () => {
    const { container } = render(LogoCloud, { logos });
    const [first, , third] = [...container.querySelectorAll('img')];
    expect(first?.getAttribute('width')).toBe('120');
    expect(first?.getAttribute('height')).toBe('40');
    expect(third?.hasAttribute('width')).toBe(false);
  });

  test('makes a logo with an href a link named by the company, and no other', () => {
    const { container } = render(LogoCloud, { logos });
    const links = container.querySelectorAll('a');
    expect(links.length).toBe(1);
    expect(links[0]?.getAttribute('href')).toBe('/customers/harborline');
    expect(links[0]?.querySelector('img')?.alt).toBe('Harborline');
  });

  test('names the list by its caption, and leaves it unnamed without one', () => {
    const captioned = render(LogoCloud, { logos, caption: 'Trusted by teams at' });
    const caption = required(captioned.container, '.cinder-logo-cloud__caption');
    expect(caption.textContent).toBe('Trusted by teams at');
    expect(required(captioned.container, 'ul').getAttribute('aria-labelledby')).toBe(caption.id);
    cleanup();
    const bare = render(LogoCloud, { logos });
    expect(required(bare.container, 'ul').hasAttribute('aria-labelledby')).toBe(false);
    expect(bare.container.querySelector('.cinder-logo-cloud__intro')).toBeNull();
  });

  test('draws the children after the caption, and nothing for an empty set of logos', () => {
    const children = createRawSnippet(() => ({ render: () => '<span>A pitch</span>' }));
    const { container } = render(LogoCloud, { logos: [], caption: 'Trusted by', children });
    const intro = required(container, '.cinder-logo-cloud__intro');
    expect([...intro.children].map((child) => child.className)).toEqual([
      'cinder-logo-cloud__caption',
      'cinder-logo-cloud__body',
    ]);
    expect(container.querySelector('ul')).toBeNull();
  });

  test('is a centred row by default and sets layout attributes only where they matter', () => {
    const fallback = render(LogoCloud, { logos });
    const root = required(fallback.container, '.cinder-logo-cloud');
    expect(root.getAttribute('data-cinder-layout')).toBe('row');
    expect(root.getAttribute('data-cinder-align')).toBe('center');
    expect(root.hasAttribute('data-cinder-columns')).toBe(false);
    cleanup();
    const grid = render(LogoCloud, { logos, layout: 'grid', align: 'start', columns: 3 });
    const gridRoot = required(grid.container, '.cinder-logo-cloud');
    expect(gridRoot.getAttribute('data-cinder-layout')).toBe('grid');
    expect(gridRoot.hasAttribute('data-cinder-align')).toBe(false);
    expect(gridRoot.getAttribute('data-cinder-columns')).toBe('3');
    cleanup();
    const split = render(LogoCloud, { logos, layout: 'split' });
    const splitRoot = required(split.container, '.cinder-logo-cloud');
    expect(splitRoot.getAttribute('data-cinder-layout')).toBe('split');
    expect(splitRoot.hasAttribute('data-cinder-columns')).toBe(false);
  });

  test('falls back to four columns for an untyped column count', () => {
    // Parsed JSON is untyped, so this reaches the component the way a CMS value would.
    const props = JSON.parse('{"layout":"grid","columns":9}');
    const many = [...logos, ...logos.map((logo) => ({ ...logo, id: `${logo.id}-again` }))];
    const { container } = render(LogoCloud, { ...props, logos: many });
    expect(required(container, '.cinder-logo-cloud').getAttribute('data-cinder-columns')).toBe('4');
  });

  test('never has more grid columns than logos', () => {
    const { container } = render(LogoCloud, { logos, layout: 'grid', columns: 6 });
    expect(required(container, '.cinder-logo-cloud').getAttribute('data-cinder-columns')).toBe('3');
  });

  test('merges a custom class and forwards other attributes to the root', () => {
    const { container } = render(LogoCloud, { logos, class: 'my-cloud', id: 'customers' });
    const root = required(container, '.cinder-logo-cloud');
    expect(root.classList.contains('my-cloud')).toBe(true);
    expect(root.id).toBe('customers');
  });

  test('shows the company name when a logo image fails to load', async () => {
    const { container } = render(LogoCloud, { logos });
    const { fireEvent } = await import('@testing-library/svelte');
    const image = required(container, 'img');
    await fireEvent.error(image);
    expect(container.querySelectorAll('img').length).toBe(2);
    expect(required(container, '.cinder-logo-cloud__fallback').textContent).toBe('Quillmark');
  });

  test('tries a logo again when its source changes after a failure', async () => {
    const { container, rerender } = render(LogoCloud, { logos });
    const { fireEvent } = await import('@testing-library/svelte');
    await fireEvent.error(required(container, 'img'));
    expect(container.querySelector('.cinder-logo-cloud__fallback')).not.toBeNull();
    const [first, ...rest] = logos;
    await rerender({ logos: [{ ...first!, src: '/logos/quillmark-fixed.svg' }, ...rest] });
    expect(container.querySelector('.cinder-logo-cloud__fallback')).toBeNull();
    expect(required(container, 'img').getAttribute('src')).toBe('/logos/quillmark-fixed.svg');
  });
});
