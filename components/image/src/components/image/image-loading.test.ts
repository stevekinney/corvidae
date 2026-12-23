/// <reference lib="dom" />
/**
 * COR-3458: the stylesheet shows an image unless `data-cinder-loading` is on the frame, and only the
 * script adds it, for an image that is not yet complete when it attaches. Each case records every
 * attribute write, so "never transparent" covers the whole mount rather than its end state.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Image } = await import('./image.svelte');

const LOADING = 'data-cinder-loading';
const restores: (() => void)[] = [];

afterEach(() => {
  cleanup();
  for (const restore of restores.splice(0)) restore();
});

/** Makes every `<img>` report `complete` and `naturalWidth` as given until the test ends. */
function stubImages(complete: boolean, naturalWidth: number): void {
  const prototype = window.HTMLImageElement.prototype;
  for (const [name, value] of [
    ['complete', complete],
    ['naturalWidth', naturalWidth],
  ] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
    Object.defineProperty(prototype, name, { configurable: true, get: () => value });
    restores.push(() => {
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
      else Reflect.deleteProperty(prototype, name);
    });
  }
}

/** Every attribute name set on any element from here on. */
function recordAttributeWrites(): () => string[] {
  const spy = spyOn(window.Element.prototype, 'setAttribute');
  restores.push(() => spy.mockRestore());
  return () => spy.mock.calls.map(([name]) => String(name));
}

function frame(container: Element): Element {
  return container.querySelector('.cinder-image')!;
}

describe('Image loading state', () => {
  test('an image that is not complete on attach is loading, then loaded after load', async () => {
    stubImages(false, 0);
    const writes = recordAttributeWrites();
    const { container } = render(Image, { src: '/a.jpg', alt: 'A' });

    expect(frame(container).hasAttribute(LOADING)).toBe(true);
    expect(writes()).toContain(LOADING);

    await fireEvent.load(container.querySelector('img')!);
    expect(frame(container).hasAttribute(LOADING)).toBe(false);
    expect(frame(container).hasAttribute('data-cinder-loaded')).toBe(true);
  });

  test('an image that is already complete never takes the loading state', () => {
    stubImages(true, 100);
    const writes = recordAttributeWrites();
    const { container } = render(Image, { src: '/a.jpg', alt: 'A' });

    expect(writes()).not.toContain(LOADING);
    expect(frame(container).hasAttribute('data-cinder-loaded')).toBe(true);
  });

  test('an image already complete with no natural width never takes the loading state', () => {
    // A broken image, or an SVG with no intrinsic size.
    stubImages(true, 0);
    const writes = recordAttributeWrites();
    render(Image, { src: '/a.svg', alt: 'A' });

    expect(writes()).not.toContain(LOADING);
  });

  test('an image that fails while loading leaves the loading state for the fallback', async () => {
    stubImages(false, 0);
    const { container } = render(Image, { src: '/broken.jpg', alt: 'Broken' });

    await fireEvent.error(container.querySelector('img')!);
    expect(frame(container).hasAttribute(LOADING)).toBe(false);
    expect(container.querySelector('.cinder-image__fallback')?.textContent).toBe('Broken');
  });

  test('a new source that is not complete is loading again', async () => {
    stubImages(false, 0);
    const { container, rerender } = render(Image, { src: '/a.jpg', alt: 'A' });
    await fireEvent.load(container.querySelector('img')!);

    await rerender({ src: '/b.jpg', alt: 'A' });
    expect(frame(container).hasAttribute(LOADING)).toBe(true);
  });
});
