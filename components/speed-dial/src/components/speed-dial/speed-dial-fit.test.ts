/**
 * The wheel's units and axes. What a browser does with the room is `speed-dial-fit.playwright.ts`'s,
 * since happy-dom has no layout: the sizes here are written on a plain object.
 */
import { describe, expect, test } from 'bun:test';
import { scrollByWheel } from './speed-dial-fit.ts';

function turn(
  sizes: { width?: number; height?: number },
  wheel: Partial<WheelEvent>,
): { scrolled: unknown[]; prevented: boolean } {
  const scrolled: unknown[] = [];
  let prevented = false;
  const panel = {
    clientWidth: 100,
    clientHeight: 100,
    scrollWidth: sizes.width ?? 100,
    scrollHeight: sizes.height ?? 100,
    scrollBy: ({ left, top }: ScrollToOptions) => scrolled.push([left, top]),
  } as unknown as HTMLElement;
  scrollByWheel(panel, {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    shiftKey: false,
    defaultPrevented: false,
    preventDefault: () => (prevented = true),
    ...wheel,
  } as WheelEvent);
  return { scrolled, prevented };
}

describe('a wheel over an action of a speed dial', () => {
  test.each([
    ['pixels', { height: 300 }, { deltaY: 40 }, [0, 40]],
    ['lines', { height: 300 }, { deltaY: 3, deltaMode: 1 }, [0, 48]],
    ['pages', { height: 300 }, { deltaY: 1, deltaMode: 2 }, [0, 100]],
    ['a row, sideways', { width: 300 }, { deltaX: -40 }, [-40, 0]],
    ['a row, with Shift', { width: 300 }, { deltaY: 40, shiftKey: true }, [40, 0]],
  ] as const)('scrolls the list by %s', (_name, sizes, wheel, by) => {
    expect(turn(sizes, wheel)).toEqual({ scrolled: [by], prevented: true });
  });

  test.each([
    ['a list that shows everything', {}, { deltaY: 40 }],
    ['a row, turned up or down', { width: 300 }, { deltaY: 40 }],
    ['a pinch', { height: 300 }, { deltaY: 40, ctrlKey: true }],
    ['a turn something else took', { height: 300 }, { deltaY: 40, defaultPrevented: true }],
  ] as const)('leaves %s to the page', (_name, sizes, wheel) => {
    expect(turn(sizes, wheel)).toEqual({ scrolled: [], prevented: false });
  });
});
