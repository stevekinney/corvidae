/// <reference lib="dom" />
import { captureZeroDelayTimers } from '@lostgradient/component-tooling/test/zero-delay-timers.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import {
  animationFrameCallbacks,
  FakeMutationObserver,
  FakeResizeObserver,
  flushAnimationFrames,
  restoreGlobal,
  setScrollMeasurements,
  setupAttachmentTests,
} from './attachments-test-support.ts';
import { overflowFadeEdges, scrollEdgeFade } from './attachments.ts';
setupHappyDom();
setupAttachmentTests();

describe('overflowFadeEdges', () => {
  test('block axis: reports the start edge and end edge independently as scroll position changes', () => {
    const node = document.createElement('div');

    overflowFadeEdges('block')(node);

    // At the very top: no start fade (nothing above), but an end fade (more
    // below) since content overflows.
    setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 300, scrollTop: 0 });
    FakeResizeObserver.instances[0]?.trigger();
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-start')).toBe(false);
    expect(node.hasAttribute('data-cinder-overflows')).toBe(true);

    // Scrolled to the middle: both edges fade.
    setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 300, scrollTop: 100 });
    node.dispatchEvent(new Event('scroll'));
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-start')).toBe(true);
    expect(node.hasAttribute('data-cinder-overflows')).toBe(true);

    // Scrolled to the very bottom: start fade only, no end fade.
    setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 300, scrollTop: 200 });
    node.dispatchEvent(new Event('scroll'));
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-start')).toBe(true);
    expect(node.hasAttribute('data-cinder-overflows')).toBe(false);
  });

  test('inline axis: reports data-cinder-overflows-inline-start / -inline-end from scrollLeft', () => {
    const node = document.createElement('div');

    overflowFadeEdges('inline')(node);

    setScrollMeasurements(node, {
      clientHeight: 0,
      scrollHeight: 0,
      clientWidth: 100,
      scrollWidth: 300,
      scrollLeft: 0,
    });
    FakeResizeObserver.instances[0]?.trigger();
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-inline-start')).toBe(false);
    expect(node.hasAttribute('data-cinder-overflows-inline-end')).toBe(true);

    setScrollMeasurements(node, {
      clientHeight: 0,
      scrollHeight: 0,
      clientWidth: 100,
      scrollWidth: 300,
      scrollLeft: 200,
    });
    node.dispatchEvent(new Event('scroll'));
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-inline-start')).toBe(true);
    expect(node.hasAttribute('data-cinder-overflows-inline-end')).toBe(false);
  });

  // Safari bounces past the start, reading a position on the other side of zero.
  test.each([
    ['block', 'column', 'ltr', -20, [false, true]],
    ['block', 'column-reverse', 'ltr', 20, [true, false]],
    ['inline', 'row', 'ltr', -20, [false, true]],
    ['inline', 'row', 'rtl', 20, [false, true]],
    ['inline', 'row-reverse', 'ltr', 20, [true, false]],
    ['inline', 'row-reverse', 'rtl', -20, [true, false]],
  ] as const)(
    '%s axis: a %s scroller read %s bouncing past its start marks nothing behind the start',
    (axis, flexDirection, direction, position, expected) => {
      const node = document.createElement('div');
      node.style.flexDirection = flexDirection;
      node.style.direction = direction;
      document.body.append(node);
      setScrollMeasurements(node, {
        clientHeight: 100,
        scrollHeight: 300,
        scrollTop: position,
        clientWidth: 100,
        scrollWidth: 300,
        scrollLeft: position,
      });

      const cleanup = overflowFadeEdges(axis)(node);
      const [start, end] =
        axis === 'block'
          ? ['data-cinder-overflows-start', 'data-cinder-overflows']
          : ['data-cinder-overflows-inline-start', 'data-cinder-overflows-inline-end'];
      expect([node.hasAttribute(start!), node.hasAttribute(end!)]).toEqual([...expected]);

      if (typeof cleanup === 'function') cleanup();
      node.remove();
    },
  );

  test('inline axis counts a right-to-left scroller by the size of its negative scrollLeft', () => {
    const node = document.createElement('div');
    node.style.direction = 'rtl';
    document.body.append(node);

    overflowFadeEdges('inline')(node);

    const measure = { clientHeight: 0, scrollHeight: 0, clientWidth: 100, scrollWidth: 300 };
    setScrollMeasurements(node, { ...measure, scrollLeft: 0 });
    FakeResizeObserver.instances[0]?.trigger();
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-inline-start')).toBe(false);
    expect(node.hasAttribute('data-cinder-overflows-inline-end')).toBe(true);

    setScrollMeasurements(node, { ...measure, scrollLeft: -200 });
    node.dispatchEvent(new Event('scroll'));
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-inline-start')).toBe(true);
    expect(node.hasAttribute('data-cinder-overflows-inline-end')).toBe(false);
    node.remove();
  });

  // A `-reverse` scroller starts at its bottom or right: it reads zero there and counts down.
  test.each([
    ['block', 'column-reverse', 'data-cinder-overflows-start', 'data-cinder-overflows'],
    [
      'inline',
      'row-reverse',
      'data-cinder-overflows-inline-start',
      'data-cinder-overflows-inline-end',
    ],
  ] as const)(
    '%s axis measures a %s scroller from its far end',
    (axis, flexDirection, startAttribute, endAttribute) => {
      const node = document.createElement('div');
      node.style.flexDirection = flexDirection;
      document.body.append(node);
      const at = (position: number) =>
        setScrollMeasurements(node, {
          clientHeight: 100,
          scrollHeight: 300,
          scrollTop: position,
          clientWidth: 100,
          scrollWidth: 300,
          scrollLeft: position,
        });
      const faded = () => [node.hasAttribute(startAttribute), node.hasAttribute(endAttribute)];

      at(0);
      const cleanup = overflowFadeEdges(axis)(node);
      expect(faded()).toEqual([true, false]);

      for (const [position, expected] of [
        [-100, [true, true]],
        [-200, [false, true]],
      ] as const) {
        at(position);
        node.dispatchEvent(new Event('scroll'));
        flushAnimationFrames();
        expect(faded()).toEqual([...expected]);
      }

      if (typeof cleanup === 'function') cleanup();
      node.remove();
    },
  );

  test('scrollEdgeFade names its axis for the mask and removes it with the measuring', () => {
    const node = document.createElement('div');

    const cleanup = scrollEdgeFade('inline')(node);
    expect(node.getAttribute('data-cinder-edge-fade')).toBe('inline');

    setScrollMeasurements(node, {
      clientHeight: 0,
      scrollHeight: 0,
      clientWidth: 100,
      scrollWidth: 300,
      scrollLeft: 0,
    });
    FakeResizeObserver.instances[0]?.trigger();
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-inline-end')).toBe(true);

    if (typeof cleanup !== 'function') throw new Error('Expected attachment cleanup');
    cleanup();
    expect(node.hasAttribute('data-cinder-edge-fade')).toBe(false);
    expect(FakeResizeObserver.instances[0]?.disconnected).toBe(true);
  });

  test('a non-overflowing container never sets either attribute', () => {
    const node = document.createElement('div');

    overflowFadeEdges('block')(node);

    setScrollMeasurements(node, { clientHeight: 200, scrollHeight: 200, scrollTop: 0 });
    FakeResizeObserver.instances[0]?.trigger();
    flushAnimationFrames();
    expect(node.hasAttribute('data-cinder-overflows-start')).toBe(false);
    expect(node.hasAttribute('data-cinder-overflows')).toBe(false);
  });

  test('clears both attributes and exits when ResizeObserver is unavailable', () => {
    const node = document.createElement('div');
    node.setAttribute('data-cinder-overflows-start', '');
    node.setAttribute('data-cinder-overflows', '');
    const resizeObserverDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: undefined });
    try {
      const cleanup = overflowFadeEdges('block')(node);

      expect(cleanup).toBeUndefined();
      expect(node.hasAttribute('data-cinder-overflows-start')).toBe(false);
      expect(node.hasAttribute('data-cinder-overflows')).toBe(false);
    } finally {
      restoreGlobal('ResizeObserver', resizeObserverDescriptor);
    }
  });

  test('teardown disconnects observers and removes the scroll listener', () => {
    const node = document.createElement('div');
    setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 300, scrollTop: 0 });

    const cleanup = overflowFadeEdges('block')(node);
    if (typeof cleanup !== 'function') throw new Error('Expected attachment cleanup');
    expect(FakeResizeObserver.instances[0]?.disconnected).toBe(false);
    expect(node.hasAttribute('data-cinder-overflows')).toBe(true);

    cleanup();
    // A scroller that changes axis is attached anew, so nothing of the old axis may stay.
    expect(node.hasAttribute('data-cinder-overflows')).toBe(false);
    expect(FakeResizeObserver.instances[0]?.disconnected).toBe(true);
    expect(FakeMutationObserver.instances[0]?.disconnected).toBe(true);

    node.dispatchEvent(new Event('scroll'));
    expect(animationFrameCallbacks.size).toBe(0);
  });

  test('falls back to timeout scheduling when animation frames are unavailable', async () => {
    const node = document.createElement('div');
    setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 100 });
    const requestAnimationFrameDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'requestAnimationFrame',
    );
    const cancelAnimationFrameDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'cancelAnimationFrame',
    );
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', {
      configurable: true,
      value: undefined,
    });
    const fallbackTimers = captureZeroDelayTimers(window);
    try {
      const cleanup = overflowFadeEdges('block')(node);
      setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 160, scrollTop: 0 });
      node.dispatchEvent(new Event('scroll'));

      await fallbackTimers.settled();
      expect(node.hasAttribute('data-cinder-overflows')).toBe(true);

      // Schedule another pending fallback timer, then tear down WHILE it is
      // still pending — this is what exercises the fallback's own
      // `cancelAnimationFrame` substitute (`window.clearTimeout`), which the
      // await above already let run to completion once.
      setScrollMeasurements(node, { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
      node.dispatchEvent(new Event('scroll'));
      cleanup?.();
    } finally {
      fallbackTimers.release();
      restoreGlobal('requestAnimationFrame', requestAnimationFrameDescriptor);
      restoreGlobal('cancelAnimationFrame', cancelAnimationFrameDescriptor);
    }
  });
});

describe('overflowFadeEdges content growth', () => {
  test('measures each child, including ones added later, so content that grows inside a fixed-size scroller refreshes the fade', () => {
    const node = document.createElement('div');
    const first = document.createElement('span');
    node.append(first);

    overflowFadeEdges('inline')(node);
    const observer = FakeResizeObserver.instances.at(-1);
    expect(observer?.observedElements).toContain(node);
    expect(observer?.observedElements).toContain(first);

    const second = document.createElement('span');
    node.append(second);
    FakeMutationObserver.instances.at(-1)?.trigger();
    expect(observer?.observedElements).toContain(second);
  });
});
