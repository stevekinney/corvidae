/// <reference lib="dom" />

import { afterEach, describe, expect, jest, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Carousel } = await import('./carousel.svelte');

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

const slides = [
  { id: 'one', label: 'Slide one', title: 'One', description: 'First' },
  { id: 'two', label: 'Slide two', title: 'Two', description: 'Second' },
  { id: 'three', label: 'Slide three', title: 'Three', description: 'Third' },
];

describe('onActiveIndexChange', () => {
  test('fires with the new index and slide when internal navigation moves the active slide', async () => {
    const onActiveIndexChange = jest.fn();
    const { container } = render(Carousel, { slides, onActiveIndexChange });
    const controls = container.querySelectorAll('.cinder-carousel__control');

    await fireEvent.click(requiredInstance(controls[1], HTMLButtonElement));

    expect(onActiveIndexChange).toHaveBeenCalledWith(1, slides[1]);
  });

  test('does not fire for a parent-driven activeIndex update', async () => {
    const onActiveIndexChange = jest.fn();
    const { rerender } = render(Carousel, { slides, activeIndex: 0, onActiveIndexChange });

    await rerender({ slides, activeIndex: 2, onActiveIndexChange });

    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });

  test('does not fire on initial mount', () => {
    const onActiveIndexChange = jest.fn();
    render(Carousel, { slides, activeIndex: 1, onActiveIndexChange });

    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });

  test('does not fire when a boundary click clamps to the same index', async () => {
    const onActiveIndexChange = jest.fn();
    const { container } = render(Carousel, { slides, activeIndex: 0, onActiveIndexChange });
    const controls = container.querySelectorAll('.cinder-carousel__control');

    await fireEvent.click(requiredInstance(controls[0], HTMLButtonElement));

    expect(onActiveIndexChange).not.toHaveBeenCalled();
  });
});
