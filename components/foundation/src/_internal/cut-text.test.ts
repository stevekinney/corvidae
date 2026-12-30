/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import { stubCutLayout } from './cut-layout-stub.ts';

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

describe('exposeCutTitle', () => {
  test('puts the full words on every cut element in one shared batch', async () => {
    const { exposeCutTitle } = await import('./cut-text.svelte.ts');
    const log: string[] = [];
    recordLayoutReads(log);
    const nodes = Array.from({ length: 3 }, (_, index) => {
      const node = document.createElement('span');
      node.textContent = ` words ${index} `;
      document.body.append(node);
      return node;
    });
    const cleanups = nodes.map((node) => exposeCutTitle(node));
    expect(log).toEqual([]);
    await Promise.resolve();
    expect(log).toEqual(['read', 'read', 'read']);
    expect(nodes.map((node) => node.title)).toEqual(['words 0', 'words 1', 'words 2']);
    for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
  });

  test('writes no title when the text fits', async () => {
    const { exposeCutTitle } = await import('./cut-text.svelte.ts');
    const restore = stubCutLayout(false);
    const node = document.createElement('span');
    node.textContent = 'short';
    node.title = 'stale';
    document.body.append(node);
    const cleanup = exposeCutTitle(node);
    await Promise.resolve();
    expect(node.hasAttribute('title')).toBe(false);
    if (typeof cleanup === 'function') cleanup();
    restore();
  });

  test('a cut value holding a native disclosure anchors to its summary, not a second stop', async () => {
    const restore = stubCutLayout(true);
    const instance = createCutText();
    const node = document.createElement('span');
    node.innerHTML = '<details><summary>More</summary>Inside</details>';
    document.body.append(node);
    const cleanup = instance.attach(node);
    await Promise.resolve();
    expect(instance.trigger?.localName).toBe('summary');
    expect(instance.tabbable).toBe(false);
    if (typeof cleanup === 'function') cleanup();
    restore();
  });

  test('counts a line clamp as cut', async () => {
    const { exposeCutTitle } = await import('./cut-text.svelte.ts');
    const restore = stubCutLayout(true);
    const height = Object.getOwnPropertyDescriptor(prototype, 'scrollWidth');
    Object.defineProperty(prototype, 'scrollWidth', { configurable: true, get: () => 100 });
    const node = document.createElement('span');
    node.textContent = 'many lines';
    document.body.append(node);
    const cleanup = exposeCutTitle(node);
    await Promise.resolve();
    expect(node.title).toBe('many lines');
    if (typeof cleanup === 'function') cleanup();
    if (height !== undefined) Object.defineProperty(prototype, 'scrollWidth', height);
    restore();
  });
});
