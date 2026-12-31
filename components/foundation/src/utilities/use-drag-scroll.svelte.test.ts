/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { useDragScroll } from './use-drag-scroll.svelte.ts';

setupHappyDom();

const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

let animationFrameCallbacks = new Map<number, FrameRequestCallback>();
let nextAnimationFrameId = 1;
let frameNow = 0;

function flushOneFrame(): void {
  frameNow += 16;
  const callbacks = Array.from(animationFrameCallbacks.values());
  animationFrameCallbacks.clear();
  for (const callback of callbacks) callback(frameNow);
}

function flushUntilSettled(maxFrames = 500): void {
  for (let i = 0; i < maxFrames && animationFrameCallbacks.size > 0; i++) {
    flushOneFrame();
  }
}

beforeEach(() => {
  animationFrameCallbacks = new Map();
  nextAnimationFrameId = 1;
  frameNow = 0;
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextAnimationFrameId;
    nextAnimationFrameId += 1;
    animationFrameCallbacks.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    animationFrameCallbacks.delete(id);
  };
});

afterEach(() => {
  globalThis.requestAnimationFrame = originalRequestAnimationFrame;
  globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
  document.body.innerHTML = '';
});

function createNode(): HTMLElement {
  const node = document.createElement('div');
  document.body.appendChild(node);
  Object.defineProperty(node, 'scrollLeft', { configurable: true, value: 0, writable: true });
  Object.defineProperty(node, 'clientWidth', { configurable: true, value: 300 });
  return node;
}

function createVerticalNode(): HTMLElement {
  const node = document.createElement('div');
  document.body.appendChild(node);
  Object.defineProperty(node, 'scrollTop', { configurable: true, value: 0, writable: true });
  Object.defineProperty(node, 'clientHeight', { configurable: true, value: 300 });
  return node;
}

function pointerEvent(
  type: string,
  init: {
    pointerId?: number;
    pointerType?: string;
    clientX?: number;
    clientY?: number;
    movementX?: number;
    movementY?: number;
    buttons?: number;
  },
): PointerEvent {
  return new PointerEvent(type, {
    buttons: init.buttons ?? 0,
    pointerId: init.pointerId ?? 1,
    pointerType: init.pointerType ?? 'mouse',
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    movementX: init.movementX ?? 0,
    movementY: init.movementY ?? 0,
    bubbles: true,
    cancelable: true,
  });
}

describe('useDragScroll', () => {
  test('ignores touch and pen pointers — they already pan the native scroller', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);
    node.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'touch', clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 50, movementX: 50 }));
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    cleanup?.();
  });

  test('does not attach any drag state when enabled() returns false', () => {
    const node = createNode();
    const cleanup = useDragScroll({ enabled: () => false })(node);
    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 50, movementX: 50 }));
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    cleanup?.();
  });

  test('does not mark dragging until the pointer moves past the 10px threshold', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);
    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 5, movementX: 5 }));
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 12, movementX: 7 }));
    expect(node.hasAttribute('data-cinder-dragging')).toBe(true);
    cleanup?.();
  });

  test('stashes and restores scroll-snap-type around a drag', () => {
    const node = createNode();
    node.style.scrollSnapType = 'x mandatory';
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    expect(node.style.scrollSnapType).toBe('none');

    node.dispatchEvent(pointerEvent('pointermove', { clientX: 20, movementX: 20 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: 20 }));
    flushUntilSettled();

    expect(node.style.scrollSnapType).toBe('x mandatory');
    cleanup?.();
  });

  test('ends the drag on a move with no button held, without scrolling to it', () => {
    const node = createNode();
    node.style.scrollSnapType = 'x mandatory';
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 100, buttons: 1 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 60, buttons: 1 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 0 }));
    flushUntilSettled();
    const rest = node.scrollLeft;
    node.dispatchEvent(pointerEvent('pointermove', { clientX: -100 }));
    flushUntilSettled();

    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    expect(node.style.scrollSnapType).toBe('x mandatory');
    expect(node.scrollLeft).toBe(rest);
    cleanup?.();
  });

  test('restores scroll-snap-type immediately for a click that never crosses the drag threshold', () => {
    const node = createNode();
    node.style.scrollSnapType = 'x mandatory';
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: 0 }));

    expect(node.style.scrollSnapType).toBe('x mandatory');
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    cleanup?.();
  });

  test('suppresses the click that follows a real drag, past threshold', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 20, movementX: 20 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: 20 }));

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    node.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);

    flushUntilSettled();
    cleanup?.();
  });

  test('does not suppress an ordinary click that never dragged', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: 0 }));

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    node.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    cleanup?.();
  });

  test('settles and calls onSettle after a released drag decays to rest', () => {
    const node = createNode();
    const onSettle = jest.fn();
    const cleanup = useDragScroll({ onSettle })(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 20, movementX: 20 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: 20 }));

    flushUntilSettled();

    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    cleanup?.();
  });

  // Which presses the scroller owns: it follows the pointer and cancels the browser's own drag.
  test.each([
    ['text', '<p></p>', 'p', true],
    ['a link', '<a href="#x"></a>', 'a', true],
    ['an image', '<img>', 'img', true],
    ['a button', '<button></button>', 'button', true],
    ['a summary', '<details><summary></summary></details>', 'summary', true],
    ['a text field', '<input type="text">', 'input', true],
    ['a link made draggable', '<a href="#x" draggable="true"></a>', 'a', false],
    ['an image made draggable', '<img draggable="true">', 'img', false],
    ['inside something draggable', '<div draggable="true"><p></p></div>', 'p', false],
    ['a range input', '<input type="range">', 'input', false],
    ['audio', '<audio controls></audio>', 'audio', false],
    ['video', '<video controls></video>', 'video', false],
  ])('a press on %s', (_name, markup, selector, owned) => {
    const node = createNode();
    node.innerHTML = markup;
    const target = node.querySelector(selector)!;
    const cleanup = useDragScroll()(node);
    const move = (clientX: number) =>
      pointerEvent('pointermove', { clientX, movementX: clientX - 100, buttons: 1 });

    target.dispatchEvent(pointerEvent('pointerdown', { clientX: 100, buttons: 1 }));
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true });
    target.dispatchEvent(dragStart);
    node.dispatchEvent(move(50));
    flushOneFrame();

    expect([dragStart.defaultPrevented, node.hasAttribute('data-cinder-dragging')]).toEqual([
      owned,
      owned,
    ]);
    expect(node.scrollLeft > 0).toBe(owned);
    node.dispatchEvent(pointerEvent('pointerup', { clientX: 50 }));
    cleanup?.();
  });

  // What a press is owed, by what is under way: places to rest 300 apart.
  test.each([
    ['taken from inside before a drag', ['press', 'capture', 'move', 'rest'], 0],
    ['taken by the scroller itself once dragging', ['press', 'move', 'own capture', 'rest'], 300],
    ['taken from inside once dragging', ['press', 'move', 'capture', 'rest'], 300],
    ['let go during a glide', ['glide', 'press', 'rest'], 300],
    ['taken from inside during a glide', ['glide', 'press', 'capture'], 300],
    ['let go during a glide, twice', ['glide', 'press', 'rest', 'press', 'rest'], 300],
  ] as const)('a press %s', (_name, steps, landing) => {
    const node = createNode();
    node.style.scrollSnapType = 'x mandatory';
    const inside = node.appendChild(document.createElement('div'));
    const cleanup = useDragScroll({ getSnapPositions: () => [0, 300, 600, 900] })(node);
    let x = 0;
    const press = () => inside.dispatchEvent(pointerEvent('pointerdown', { clientX: x }));
    const move = () => {
      // A flick this small coasts to the next place, so a row sent farther shows.
      x -= 20;
      node.dispatchEvent(pointerEvent('pointermove', { clientX: x, movementX: -20, buttons: 1 }));
    };
    const rest = () => node.dispatchEvent(pointerEvent('pointerup', { clientX: x }));
    const run = {
      press,
      move,
      rest,
      capture: () => inside.dispatchEvent(pointerEvent('gotpointercapture', {})),
      'own capture': () => node.dispatchEvent(pointerEvent('gotpointercapture', {})),
      // A flick whose row has set off and not arrived.
      glide: () => {
        press();
        move();
        rest();
        flushOneFrame();
        flushOneFrame();
      },
    };

    for (const step of steps) run[step]();
    flushUntilSettled(200);

    // A coast ends within half a pixel of its place; a browser snaps the rest of the way.
    expect(node.scrollLeft).toBeCloseTo(landing, 0);
    expect(node.style.scrollSnapType).toBe('x mandatory');
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
    cleanup?.();
  });

  test('snaps to the nearest supplied snap position on release', () => {
    const node = createNode();
    const cleanup = useDragScroll({ getSnapPositions: () => [0, 300, 600] })(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    // A single synthetic move (unlike many small real pointermove events)
    // concentrates the whole 250px delta into one frame's velocity, so the
    // decay-projected coast distance (velocity * friction / (1 - friction),
    // ~19x at this engine's friction) lands far past all three candidates —
    // 300 is 250 units away from the drag's raw endpoint, 600 only 350
    // further beyond a projection multiple times that size, so 600 is
    // unambiguously nearest.
    node.dispatchEvent(pointerEvent('pointermove', { clientX: -250, movementX: -250 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: -250 }));

    flushUntilSettled();

    expect(node.scrollLeft).toBeCloseTo(600, 0);
    cleanup?.();
  });

  test('coasts to a natural stop without snapping when no snap positions are supplied', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: -50, movementX: -50 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: -50 }));

    flushUntilSettled();

    // Coasts to wherever momentum carries it — just confirm it actually moved
    // and stopped updating scrollLeft once settled.
    expect(node.scrollLeft).not.toBe(0);
    const scrollLeftAtSettle = node.scrollLeft;
    flushUntilSettled();
    expect(node.scrollLeft).toBe(scrollLeftAtSettle);
    cleanup?.();
  });

  test('proximity snap mode does not snap when released far from a snap position', () => {
    const node = createNode();
    // A -50px move projects to a natural coast of ~1000 (friction 0.95).
    // Neither candidate is within a third of the 300px snapport (100px) of
    // that projection, so proximity mode must leave the natural coast alone.
    const cleanup = useDragScroll({
      snapMode: 'proximity',
      getSnapPositions: () => [0, 5000],
    })(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: -50, movementX: -50 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientX: -50 }));

    flushUntilSettled();

    expect(node.scrollLeft).toBeCloseTo(1000, 0);
    cleanup?.();
  });

  test("axis: 'y' drag-scrolls scrollTop instead of scrollLeft — for ScrollArea's vertical direction", () => {
    const node = createVerticalNode();
    const cleanup = useDragScroll({ axis: 'y' })(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientY: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientY: 20, movementY: 20 }));
    node.dispatchEvent(pointerEvent('pointerup', { clientY: 20 }));

    flushUntilSettled();

    // Moves `scrollTop` — this is a vertical drag.
    expect(node.scrollTop).not.toBe(0);
    cleanup?.();
  });

  test('drags by the pointer positions in an engine that reports no movementX', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 100 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 40 }));
    flushUntilSettled();

    expect(node.scrollLeft).toBeGreaterThan(0);
    cleanup?.();
  });

  test('cleanup removes listeners so a later pointerdown has no effect', () => {
    const node = createNode();
    const cleanup = useDragScroll()(node);
    cleanup?.();

    node.dispatchEvent(pointerEvent('pointerdown', { clientX: 0 }));
    node.dispatchEvent(pointerEvent('pointermove', { clientX: 50, movementX: 50 }));
    expect(node.hasAttribute('data-cinder-dragging')).toBe(false);
  });
});
