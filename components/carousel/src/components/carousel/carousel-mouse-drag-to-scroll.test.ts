/// <reference lib="dom" />

import { afterEach, describe, expect, jest, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: Carousel } = await import('./carousel.svelte');

function installMatchMediaMock(matches: boolean) {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = (query: string) =>
    ({
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }) as MediaQueryList;
  return () => {
    window.matchMedia = originalMatchMedia;
  };
}

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

const slides = [
  { id: 'one', label: 'Slide one', title: 'One', description: 'First' },
  { id: 'two', label: 'Slide two', title: 'Two', description: 'Second' },
  { id: 'three', label: 'Slide three', title: 'Three', description: 'Third' },
];

describe('mouse drag-to-scroll', () => {
  const localScopeMarker = true;
  function dispatchMousePointer(
    target: EventTarget,
    type: string,
    init: { clientX?: number; movementX?: number; pointerId?: number } = {},
  ): void {
    if (!localScopeMarker) return;
    target.dispatchEvent(
      new PointerEvent(type, {
        pointerId: init.pointerId ?? 1,
        pointerType: 'mouse',
        clientX: init.clientX ?? 0,
        movementX: init.movementX ?? 0,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  test('marks the viewport dragging once a mouse drag crosses the threshold', () => {
    const { container } = render(Carousel, { slides });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: 20, movementX: 20 });

    expect(viewport.hasAttribute('data-cinder-dragging')).toBe(true);
    dispatchMousePointer(window, 'pointerup', { clientX: 20 });
  });

  /** Gives the row the layout of slides 300 wide, one in view. */
  function layOut(viewport: HTMLElement): void {
    const define = (element: Element, values: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(values)) {
        Object.defineProperty(element, name, { configurable: true, value });
      }
    };
    define(viewport, {
      clientWidth: 300,
      scrollWidth: 900,
      getBoundingClientRect: () => ({ left: 0, width: 300 }),
    });
    [...viewport.children].forEach((slide, index) => {
      define(slide, {
        offsetLeft: index * 300,
        getBoundingClientRect: () => ({ left: index * 300 - viewport.scrollLeft, width: 300 }),
      });
    });
  }

  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  test('the slide a drag lands on is the current one from the release on', async () => {
    const changes: number[] = [];
    const { container, getByRole } = render(Carousel, {
      slides: slides.map((slide) => ({ ...slide, href: `#${slide.id}` })),
      onActiveIndexChange: (index: number) => changes.push(index),
    });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    const second = requiredInstance(viewport.children[1], HTMLElement);
    requiredInstance(viewport.querySelector('a'), HTMLElement).focus();

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: -100 });
    await frame();
    expect([changes, second.inert]).toEqual([[], true]);
    dispatchMousePointer(window, 'pointerup', { clientX: -100 });
    await tick();

    expect(viewport.scrollLeft).toBeLessThan(290);
    expect([changes, second.inert]).toEqual([[1], false]);
    expect(viewport.hasAttribute('data-cinder-gliding')).toBe(true);
    expect(getByRole('button', { name: 'Previous' }).hasAttribute('disabled')).toBe(false);
    expect(getByRole('button', { name: 'Go to Slide two' }).getAttribute('aria-current')).toBe(
      'true',
    );
    // The slide that is left takes no focus with it.
    expect(document.activeElement).toBe(viewport);

    while (viewport.hasAttribute('data-cinder-dragging')) await frame();
    await tick();
    expect(viewport.scrollLeft).toBe(300);
    expect(viewport.hasAttribute('data-cinder-gliding')).toBe(false);
    expect(changes).toEqual([1]);
  });

  test('a slide the page chooses during a drag wins over the one it lands on', async () => {
    const changes: number[] = [];
    const properties = { slides, onActiveIndexChange: (index: number) => changes.push(index) };
    const { container, rerender } = render(Carousel, properties);
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    const asked = jest.fn();
    viewport.scrollTo = asked;

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: -100 });
    await frame();
    await rerender({ ...properties, activeIndex: 2 });
    dispatchMousePointer(window, 'pointerup', { clientX: -100 });
    await tick();

    expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ left: 600 }));
    expect(viewport.hasAttribute('data-cinder-dragging')).toBe(false);
    expect(changes).toEqual([]);
  });

  test('a move taken back before it shows leaves the row to the page', async () => {
    const { container, rerender } = render(Carousel, { slides, activeIndex: 0 });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    const asked = jest.fn();
    viewport.scrollTo = asked;

    await rerender({ slides, activeIndex: 1 });
    await rerender({ slides, activeIndex: 0 });
    // The scroll that calls the move off is heard like a person's, and its end may come much later.
    viewport.dispatchEvent(new window.Event('scroll'));
    await rerender({ slides, activeIndex: 2 });

    expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ left: 600 }));
  });

  test('a drag let go before a frame is drawn counts from the slide Next went to', async () => {
    const changes: number[] = [];
    const { container, getByRole } = render(Carousel, {
      slides,
      onActiveIndexChange: (index: number) => changes.push(index),
    });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    viewport.scrollTo = jest.fn(() => (viewport.scrollLeft = 300));

    getByRole('button', { name: 'Next' }).click();
    await tick();
    // The row comes to rest on the second slide.
    await frame();
    await frame();
    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: -40 });
    dispatchMousePointer(window, 'pointerup', { clientX: -40 });
    await tick();

    expect(changes).toEqual([1, 2]);
  });

  test.each([
    ['later', 2, 301],
    ['earlier', 0, 299],
  ])('a move to a %s slide is called off from a pixel on its way', async (_name, to, nudge) => {
    const { container, rerender } = render(Carousel, { slides, activeIndex: 1 });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    viewport.scrollTo = jest.fn();
    const written: number[] = [];
    Object.defineProperty(viewport, 'scrollLeft', {
      configurable: true,
      get: () => written.at(-1) ?? 300,
      set: (value: number) => written.push(value),
    });

    await rerender({ slides, activeIndex: to });
    await rerender({ slides, activeIndex: 1 });

    expect(written.slice(0, 2)).toEqual([nudge, 300]);
  });

  test('a slide out of view has no say in the height during a drag or its glide', async () => {
    const { container } = render(Carousel, { slides, activeIndex: 1 });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    viewport.scrollLeft = 300;
    const away = () =>
      [...viewport.children].map((slide) => slide.hasAttribute('data-cinder-collapsed'));

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: -100 });
    await frame();
    await frame();
    expect(viewport.scrollLeft).toBeGreaterThan(301);
    expect(away()).toEqual([true, false, false]);
    dispatchMousePointer(window, 'pointerup', { clientX: -100 });
    await frame();
    await tick();
    expect(viewport.hasAttribute('data-cinder-gliding')).toBe(true);
    expect(away()).toEqual([true, false, false]);
  });

  test('a finger that stops a glide ends it, so nothing moves the row under the finger', async () => {
    const { container } = render(Carousel, { slides });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);
    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: -100 });
    await frame();
    dispatchMousePointer(window, 'pointerup', { clientX: -100 });
    await frame();
    expect(viewport.hasAttribute('data-cinder-dragging')).toBe(true);

    const finger = { pointerId: 7, pointerType: 'touch', bubbles: true };
    viewport.dispatchEvent(new PointerEvent('pointerdown', finger));
    expect(viewport.hasAttribute('data-cinder-dragging')).toBe(false);
    // The browser takes the finger for a pan, and from here only the finger moves the row.
    viewport.dispatchEvent(new PointerEvent('pointercancel', finger));
    const at = viewport.scrollLeft;
    for (let count = 0; count < 5; count += 1) await frame();
    expect(viewport.scrollLeft).toBe(at);
  });

  test('a drag from rest moves the row and makes the slide it lands on current', async () => {
    const changes: number[] = [];
    const { container } = render(Carousel, {
      slides,
      onActiveIndexChange: (index: number) => changes.push(index),
    });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    layOut(viewport);

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: -100 });
    for (let count = 0; count < 5; count += 1) await frame();
    expect(viewport.scrollLeft).toBeGreaterThan(0);
    expect(viewport.children[1]?.hasAttribute('data-cinder-collapsed')).toBe(false);

    dispatchMousePointer(window, 'pointerup', { clientX: -100 });
    while (viewport.hasAttribute('data-cinder-dragging')) await frame();
    expect(viewport.scrollLeft).toBe(300);
    expect(changes).toEqual([1]);
  });

  test('does not treat a touch pointer as a mouse drag — the native scroller still owns it', () => {
    const { container } = render(Carousel, { slides });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );

    viewport.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 0,
        bubbles: true,
      }),
    );
    viewport.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 20,
        movementX: 20,
        bubbles: true,
      }),
    );

    // The mouse-only drag engine never engages for touch — the existing
    // touch-pan interaction-layout widening is what's tracking this instead.
    expect(viewport.hasAttribute('data-cinder-dragging')).toBe(false);
  });

  test('does not attach the drag engine under prefers-reduced-motion', () => {
    const restoreMatchMedia = installMatchMediaMock(true);
    try {
      const { container } = render(Carousel, { slides });
      const viewport = requiredInstance(
        container.querySelector('.cinder-carousel__viewport'),
        HTMLElement,
      );

      dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
      dispatchMousePointer(viewport, 'pointermove', { clientX: 50, movementX: 50 });

      expect(viewport.hasAttribute('data-cinder-dragging')).toBe(false);
      dispatchMousePointer(window, 'pointerup', { clientX: 50 });
    } finally {
      restoreMatchMedia();
    }
  });

  test('suppresses the click on slide content that follows a real mouse drag', () => {
    const linkedSlides = [{ ...slides[0]!, href: '/details' }, ...slides.slice(1)];
    const { container } = render(Carousel, { slides: linkedSlides });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    const link = requiredInstance(
      container.querySelector('.cinder-carousel__link'),
      HTMLAnchorElement,
    );

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(viewport, 'pointermove', { clientX: 20, movementX: 20 });
    dispatchMousePointer(window, 'pointerup', { clientX: 20 });

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
  });

  test('does not suppress an ordinary click on slide content with no drag', () => {
    const linkedSlides = [{ ...slides[0]!, href: '/details' }, ...slides.slice(1)];
    const { container } = render(Carousel, { slides: linkedSlides });
    const viewport = requiredInstance(
      container.querySelector('.cinder-carousel__viewport'),
      HTMLElement,
    );
    const link = requiredInstance(
      container.querySelector('.cinder-carousel__link'),
      HTMLAnchorElement,
    );

    dispatchMousePointer(viewport, 'pointerdown', { clientX: 0 });
    dispatchMousePointer(window, 'pointerup', { clientX: 0 });

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(false);
  });
});
