/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Testimonial } = await import('./testimonial.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const { createRawSnippet } = await import('svelte');

afterEach(() => cleanup());

const AUTHOR = { name: 'Priya Raman', role: 'Head of Platform, Northwind' };

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('Testimonial', () => {
  test('is a figure holding a blockquote and a figcaption with the author', () => {
    const { container } = render(Testimonial, { quote: 'It just works.', author: AUTHOR });
    const figure = required(container, 'figure.cinder-testimonial');
    expect(required(figure, 'blockquote').textContent).toBe('It just works.');
    const caption = required(figure, 'figcaption');
    expect(caption.textContent).toContain('Priya Raman');
    expect(caption.textContent).toContain('Head of Platform, Northwind');
  });

  test('never puts quotation marks in the quote text', () => {
    const { container } = render(Testimonial, { quote: 'It just works.', author: AUTHOR });
    expect(required(container, 'blockquote').textContent).not.toMatch(/["“”]/);
  });

  test('draws no logo, rating, role or layout attributes it was not given', () => {
    const { container } = render(Testimonial, { quote: 'Fine.', author: { name: 'Sam Lee' } });
    const figure = required(container, 'figure');
    expect(container.querySelector('.cinder-testimonial__logo')).toBeNull();
    expect(container.querySelector('.cinder-rating-field')).toBeNull();
    expect(container.querySelector('.cinder-testimonial__role')).toBeNull();
    for (const name of ['size', 'align', 'surface']) {
      expect(figure.hasAttribute(`data-cinder-${name}`)).toBe(false);
    }
  });

  test('reflects featured, centred and card in data attributes', () => {
    const { container } = render(Testimonial, {
      quote: 'Fine.',
      author: AUTHOR,
      size: 'featured',
      align: 'center',
      surface: 'card',
    });
    const figure = required(container, 'figure');
    expect(figure.getAttribute('data-cinder-size')).toBe('featured');
    expect(figure.getAttribute('data-cinder-align')).toBe('center');
    expect(figure.getAttribute('data-cinder-surface')).toBe('card');
  });

  test('renders the logo above the quote', () => {
    const logo = createRawSnippet(() => ({ render: () => '<img alt="Northwind" src="x.svg">' }));
    const { container } = render(Testimonial, { quote: 'Fine.', author: AUTHOR, logo });
    const logoRegion = required(container, '.cinder-testimonial__logo');
    expect(logoRegion.querySelector('img')?.getAttribute('alt')).toBe('Northwind');
    const figure = required(container, 'figure');
    expect(
      logoRegion.compareDocumentPosition(required(figure, 'blockquote')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('shows the rating read-only with a text equivalent', () => {
    const { container } = render(Testimonial, { quote: 'Fine.', author: AUTHOR, rating: 4 });
    const image = required(container, '[role="img"]');
    expect(image.getAttribute('aria-label')).toContain('4 stars out of 5');
    expect(container.querySelector('[role="radio"]')).toBeNull();
  });

  test('clamps an out-of-range rating and ignores a non-number', () => {
    const high = render(Testimonial, { quote: 'Fine.', author: AUTHOR, rating: 9 });
    expect(required(high.container, '[role="img"]').getAttribute('aria-label')).toContain(
      '5 stars out of 5',
    );
    cleanup();
    const untyped = render(Testimonial, {
      quote: 'Fine.',
      author: AUTHOR,
      rating: 'five' as never,
    });
    expect(untyped.container.querySelector('[role="img"]')).toBeNull();
  });

  test('shows initials without an image and leaves the avatar silent beside the printed name', () => {
    const { container } = render(Testimonial, { quote: 'Fine.', author: AUTHOR });
    const avatar = required(container, '.cinder-avatar');
    expect(avatar.textContent?.trim()).toBe('PR');
    expect(avatar.querySelector('img')).toBeNull();
  });

  test('uses the photo when avatarSrc is given, as decorative', () => {
    const { container } = render(Testimonial, {
      quote: 'Fine.',
      author: { ...AUTHOR, avatarSrc: '/priya.jpg' },
    });
    const image = required(container, '.cinder-avatar img');
    expect(image.getAttribute('src')).toBe('/priya.jpg');
    expect(image.getAttribute('alt')).toBe('');
  });

  test('no font-family uses the heading weight token', async () => {
    const css = await Bun.file(new URL('./testimonial.css', import.meta.url)).text();
    expect(css).not.toMatch(/font-family:[^;]*--cinder-font-heading/);
  });
});
