/**
 * The wheel's units and axes, and what `fitSpeedDial` does with sizes a browser gives only in a
 * corner: what it does with real ones is `speed-dial-fit.playwright.ts`'s. happy-dom has no layout,
 * so the sizes here are written on the elements.
 */
import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { fitSpeedDial, scrollByWheel } from './speed-dial-fit.ts';

setupHappyDom();

/** An open dial of one 60px action on a 400px by 300px screen, its trigger 40px tall. */
function dial(triggerTop: number) {
  Object.defineProperties(document.documentElement, {
    clientWidth: { configurable: true, value: 400 },
    clientHeight: { configurable: true, value: 300 },
  });
  const panel = document.createElement('div');
  const action = document.createElement('div');
  action.className = 'cinder-speed-dial-action';
  Object.defineProperty(action, 'offsetHeight', { value: 60 });
  panel.append(action);
  /** The room style the panel carried each time it was measured. */
  const measuredWith: string[] = [];
  Object.defineProperties(panel, {
    offsetWidth: { value: 100 },
    offsetHeight: {
      get: () => {
        measuredWith.push(panel.style.getPropertyValue('--_cinder-speed-dial-room-block'));
        return 500;
      },
    },
  });
  const trigger = document.createElement('button');
  trigger.getBoundingClientRect = () => new DOMRect(180, triggerTop, 40, 40);
  return { panel, trigger, measuredWith };
}

const fitUp = (panel: HTMLElement, trigger: HTMLElement) =>
  fitSpeedDial({ panel, trigger, layer: null, requested: 'up', held: null, offset: 4 });

describe('the room a speed dial is given', () => {
  test('is read with the cap it had taken off, and the cap is left as it was', () => {
    const { panel, trigger, measuredWith } = dial(200);
    panel.style.setProperty('--_cinder-speed-dial-room-block', '90px');

    expect(fitUp(panel, trigger).style).toBe('--_cinder-speed-dial-room-block: 188px;');
    expect(measuredWith).toEqual(['', '']);
    expect(panel.style.getPropertyValue('--_cinder-speed-dial-room-block')).toBe('90px');
  });

  test('is never less than one action, where no side holds that much', () => {
    // 28px above the trigger once the offset and the edge are taken, and less below it.
    const { panel, trigger } = dial(40);
    trigger.getBoundingClientRect = () => new DOMRect(180, 40, 40, 240);

    expect(fitUp(panel, trigger)).toEqual({
      direction: 'up',
      style: '--_cinder-speed-dial-room-block: 60px;',
    });
  });
});

/**
 * A `left` dial on a screen 1000 by 300px unless told otherwise: a 40px trigger with `left` px of
 * room before it once the offset and the edge are taken, a list 600px long and a 60px action.
 */
function sidewaysFit(
  left: number,
  held: 'left' | null,
  screen = { width: 1000, height: 300, top: 130 },
) {
  Object.defineProperties(document.documentElement, {
    clientWidth: { configurable: true, value: screen.width },
    clientHeight: { configurable: true, value: screen.height },
  });
  const panel = document.createElement('div');
  const action = document.createElement('div');
  action.className = 'cinder-speed-dial-action';
  Object.defineProperties(action, { offsetWidth: { value: 60 }, offsetHeight: { value: 40 } });
  panel.append(action);
  const row = () => ['left', 'right'].includes(panel.getAttribute('data-cinder-direction')!);
  Object.defineProperties(panel, {
    offsetWidth: { get: () => (row() ? 600 : 100) },
    offsetHeight: { get: () => (row() ? 40 : 600) },
  });
  const trigger = document.createElement('button');
  trigger.getBoundingClientRect = () => new DOMRect(left + 12, screen.top, 40, 40);
  return fitSpeedDial({ panel, trigger, layer: null, requested: 'left', held, offset: 4 })
    .direction;
}

describe('the side a sideways speed dial holds', () => {
  // With 250px before the trigger, 674px are left after it, which holds the whole row.
  test.each([
    ['is chosen afresh while none is held', 400, null, 'right'],
    ['is kept while no other side shows twice as much of the list', 400, 'left', 'left'],
    ['is let go for one that shows at least twice as much', 250, 'left', 'right'],
  ] as const)('%s', (_name, left, held, expected) => {
    expect(sidewaysFit(left, held)).toBe(expected);
  });

  // 50px before the trigger, 80px after it and 78px above or below: no side shows twice as much of
  // the list as the held one, which has no room for its 60px action.
  test('is let go when it has no room for one action', () => {
    expect(sidewaysFit(50, 'left', { width: 194, height: 220, top: 90 })).toBe('right');
  });
});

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
