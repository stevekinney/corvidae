/// <reference lib="dom" />
import { beforeAll, describe, expect, test } from 'bun:test';

import { setupHappyDom } from './happy-dom.ts';
import { stubPrototypeMethod } from './prototype-stub.ts';

beforeAll(() => {
  setupHappyDom();
});

describe('stubPrototypeMethod', () => {
  test('restoring an inherited method leaves no own property to shadow an ancestor stub', () => {
    const hadOwn = Object.hasOwn(HTMLElement.prototype, 'getBoundingClientRect');
    const restore = stubPrototypeMethod(
      HTMLElement.prototype,
      'getBoundingClientRect',
      () => new DOMRect(0, 0, 10, 10),
    );
    const element = document.createElement('div');
    expect(element.getBoundingClientRect().width).toBe(10);
    restore();
    expect(Object.hasOwn(HTMLElement.prototype, 'getBoundingClientRect')).toBe(hadOwn);

    const restoreAncestor = stubPrototypeMethod(
      Element.prototype,
      'getBoundingClientRect',
      () => new DOMRect(0, 0, 42, 42),
    );
    try {
      expect(element.getBoundingClientRect().width).toBe(42);
    } finally {
      restoreAncestor();
    }
  });

  test('restores an own method to its exact descriptor', () => {
    const before = Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect');
    const restore = stubPrototypeMethod(
      Element.prototype,
      'getBoundingClientRect',
      () => new DOMRect(),
    );
    restore();
    expect(Object.getOwnPropertyDescriptor(Element.prototype, 'getBoundingClientRect')).toEqual(
      before,
    );
  });

  test('calls the stub with the receiving element and lets it fall through', () => {
    const original = HTMLElement.prototype.getBoundingClientRect;
    const receivers: Element[] = [];
    const restore = stubPrototypeMethod(
      HTMLElement.prototype,
      'getBoundingClientRect',
      function (this: HTMLElement): DOMRect {
        receivers.push(this);
        return original.call(this);
      },
    );
    try {
      const element = document.createElement('span');
      expect(element.getBoundingClientRect()).toBeInstanceOf(DOMRect);
      expect(receivers).toEqual([element]);
    } finally {
      restore();
    }
  });

  test('nested stubs restore in reverse order to the original', () => {
    const hadOwn = Object.hasOwn(HTMLElement.prototype, 'scrollIntoView');
    const restoreOuter = stubPrototypeMethod(HTMLElement.prototype, 'scrollIntoView', () => {});
    const outer = HTMLElement.prototype.scrollIntoView;
    const restoreInner = stubPrototypeMethod(HTMLElement.prototype, 'scrollIntoView', () => {});
    restoreInner();
    expect(HTMLElement.prototype.scrollIntoView).toBe(outer);
    restoreOuter();
    expect(Object.hasOwn(HTMLElement.prototype, 'scrollIntoView')).toBe(hadOwn);
  });
});
