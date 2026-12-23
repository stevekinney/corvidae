/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render: mountImage } = await import('@testing-library/svelte');
const { default: Image } = await import('./image.svelte');

afterEach(() => cleanup());

const stylesheet = await Bun.file(new URL('./image.css', import.meta.url)).text();

function wrapper(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>('.cinder-image')!;
}

// COR-3476: the box is the same with a `<picture>` around the image.
for (const [variant, extraProps] of [
  ['without sources', {}],
  ['with sources', { sources: [{ srcset: '/a.avif', type: 'image/avif' }] }],
] as const) {
  describe(variant, () => {
    const render = ((component: Parameters<typeof mountImage>[0], options: { props: object }) =>
      mountImage(component, {
        props: { ...options.props, ...extraProps },
      })) as unknown as typeof mountImage;

    describeBox(render);
  });
}

function describeBox(render: typeof mountImage) {
  describe('Image box', () => {
    test('width and height hold the box open at the image proportions', () => {
      const { container } = render(Image, {
        props: { src: '/a.jpg', alt: 'A', width: 720, height: 460 },
      });
      expect(wrapper(container).style.aspectRatio).toBe('720 / 460');
    });

    test('a native width caps the box, so the image never fills a wide column to a hero', () => {
      const { container } = render(Image, {
        props: { src: '/a.jpg', alt: 'A', width: 720, height: 460 },
      });
      expect(wrapper(container).style.maxInlineSize).toBe('720px');
      const sized = render(Image, {
        props: { src: '/b.jpg', alt: 'B', width: 720, size: 'avatar' },
      });
      expect(wrapper(sized.container).style.maxInlineSize).toBe('');
    });

    test('a hairline overlay keeps the edge of an image that matches the page', () => {
      expect(
        /\.cinder-image:not\(\[data-cinder-size='icon'\]\)::after\s*\{[^}]*var\(--cinder-border-strong\)/.test(
          stylesheet,
        ),
      ).toBe(true);
    });

    test('an explicit ratio wins over the dimensions', () => {
      const { container } = render(Image, {
        props: { src: '/a.jpg', alt: 'A', width: 720, height: 460, ratio: '16 / 9' },
      });
      expect(wrapper(container).style.aspectRatio).toBe('16 / 9');
    });

    test('a named size keeps its own proportions, so dimensions never override them', () => {
      const { container } = render(Image, {
        props: { src: '/a.jpg', alt: 'A', width: 720, height: 460, size: 'avatar' },
      });
      expect(wrapper(container).style.aspectRatio).toBe('');
    });

    test('an image with no dimensions sets no inline ratio', () => {
      const { container } = render(Image, { props: { src: '/a.jpg', alt: 'A' } });
      expect(wrapper(container).style.aspectRatio).toBe('');
    });

    test('a source that fails to load keeps a 3:2 box unless a ratio or size says otherwise', () => {
      expect(stylesheet).toContain(
        '.cinder-image:has(> .cinder-image__fallback):not([data-cinder-size]) {\n    aspect-ratio: 3 / 2;',
      );
    });
  });
}
