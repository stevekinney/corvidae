/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { createCutText } = await import('./cut-text.svelte.ts');

const prototype = HTMLElement.prototype;
const original = Object.getOwnPropertyDescriptor(prototype, 'scrollWidth');

afterEach(() => {
  if (original === undefined) Reflect.deleteProperty(prototype, 'scrollWidth');
  else Object.defineProperty(prototype, 'scrollWidth', original);
  document.body.replaceChildren();
});

/** Records each layout read in `log`, and reports every element as wider than its box. */
function recordLayoutReads(log: string[]): void {
  Object.defineProperty(prototype, 'scrollWidth', {
    configurable: true,
    get() {
      log.push('read');
      return 300;
    },
  });
}

describe('createCutText', () => {
  // A read of `scrollWidth` after the document changed forces a full style recalculation. Each
  // element measured as it mounted cost one per cut cell, and a hundred-row table on a page with
  // costly `:has()` rules froze for close to a minute (COR-2906). Mounting many must read once.
  test('measures every element mounted together in one batch, after all of them are attached', async () => {
    const log: string[] = [];
    recordLayoutReads(log);
    const instances = Array.from({ length: 3 }, () => createCutText());
    const cleanups = instances.map((instance) => {
      const node = document.createElement('span');
      document.body.append(node);
      const cleanup = instance.attach(node);
      log.push('attach');
      return cleanup;
    });

    expect(log).toEqual(['attach', 'attach', 'attach']);
    await Promise.resolve();
    expect(log).toEqual(['attach', 'attach', 'attach', 'read', 'read', 'read']);
    expect(instances.map((instance) => instance.cut)).toEqual([true, true, true]);
    for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
  });

  test('does not measure or write an element detached before its batch runs', async () => {
    const log: string[] = [];
    recordLayoutReads(log);
    const instance = createCutText();
    const node = document.createElement('span');
    document.body.append(node);
    const cleanup = instance.attach(node);
    if (typeof cleanup === 'function') cleanup();
    await Promise.resolve();
    expect(log).toEqual([]);
    expect(instance.cut).toBe(false);
    expect(instance.element).toBeNull();
  });
});
