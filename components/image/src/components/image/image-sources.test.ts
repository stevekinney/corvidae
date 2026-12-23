/// <reference lib="dom" />
/** COR-3476: `sources` draws a `<picture>` around the image, in order. */
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Image } = await import('./image.svelte');

afterEach(() => cleanup());

const sources = [
  { srcset: '/wide.avif 2x', type: 'image/avif', sizes: '100vw', media: '(min-width: 40rem)' },
  { srcset: '/narrow.webp' },
];

describe('Image sources', () => {
  test('renders each source in order inside a picture, before the img', () => {
    const { container } = render(Image, { src: '/a.jpg', alt: 'A', sources });
    const picture = container.querySelector('.cinder-image > picture')!;
    expect([...picture.children].map((child) => child.tagName)).toEqual([
      'SOURCE',
      'SOURCE',
      'IMG',
    ]);
    const [first, second] = picture.querySelectorAll('source');
    expect(['srcset', 'type', 'sizes', 'media'].map((name) => first!.getAttribute(name))).toEqual([
      '/wide.avif 2x',
      'image/avif',
      '100vw',
      '(min-width: 40rem)',
    ]);
    expect(second!.getAttributeNames()).toEqual(['srcset']);
    expect(picture.querySelector('img')!.getAttribute('src')).toBe('/a.jpg');
  });

  test('an empty list renders no picture and no stray attribute', () => {
    const { container } = render(Image, { src: '/a.jpg', alt: 'A', sources: [] });
    expect(container.querySelector('picture')).toBeNull();
    expect(container.querySelector('img')!.hasAttribute('sources')).toBe(false);
  });

  test('a failed picture gets a fresh chance when its sources change', async () => {
    const { container, rerender } = render(Image, { src: '/a.jpg', alt: 'A', sources });
    await fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();

    await rerender({ src: '/a.jpg', alt: 'A', sources: [{ srcset: '/fixed.webp' }] });
    expect(container.querySelector('source')?.getAttribute('srcset')).toBe('/fixed.webp');
    expect(container.querySelector('img')).not.toBeNull();
  });
});
