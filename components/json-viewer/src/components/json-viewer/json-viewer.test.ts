/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: JsonViewer } = await import('./json-viewer.svelte');

afterEach(() => cleanup());

describe('JsonViewer flat styling', () => {
  test('renders no header bar, no copy chip and no border frame', async () => {
    const { container } = render(JsonViewer, { value: { name: 'Alice' } });
    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelector('.cinder-json-viewer__header')).toBeNull();
    expect(container.querySelector('.cinder-copy-button')).toBeNull();

    const css = await Bun.file(new URL('./json-viewer.css', import.meta.url)).text();
    const rootRule = /\.cinder-json-viewer\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(rootRule).not.toMatch(/(?<![\w-])border(?:-(?!radius)[a-z-]+)?\s*:/);
    expect(rootRule).toContain('background: var(--cinder-surface-inset)');
  });

  test('is two-tone: muted keys and no per-type syntax colours', async () => {
    const css = await Bun.file(new URL('./json-viewer.css', import.meta.url)).text();
    const keyRule = /\.cinder-json-viewer__key\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
    expect(keyRule).toContain('color: var(--cinder-text-muted)');
    expect(css).not.toContain("data-cinder-type='string'");
    expect(css).not.toContain("data-cinder-type='number'");
    expect(css).not.toContain("data-cinder-type='boolean'");
    expect(css).not.toContain('--cinder-status-');
  });

  test('keeps disclosure targets at least 44px and disjoint on a coarse pointer', async () => {
    const css = await Bun.file(new URL('./json-viewer.css', import.meta.url)).text();
    const coarse = /@media \(any-pointer: coarse\)\s*\{([\s\S]*?)\n  \}/.exec(css)?.[1] ?? '';
    const toggle = /\.cinder-json-viewer__toggle\s*\{([^}]*)\}/.exec(coarse)?.[1] ?? '';

    expect(coarse).not.toBe('');
    // Tree disclosures may be adjacent or nested, so their actual boxes—not overlapping pseudos—own
    // the complete coarse-pointer target.
    expect(toggle).toContain('min-inline-size: var(--cinder-touch-target-min)');
    expect(toggle).toContain('min-block-size: var(--cinder-touch-target-min)');
    expect(coarse).not.toContain('.cinder-json-viewer__toggle::');
  });
});

describe('JsonViewer', () => {
  test('renders a primitive value', () => {
    const { container } = render(JsonViewer, { value: 'hello' });
    expect(container.querySelector('.cinder-json-viewer__value')?.textContent?.trim()).toContain(
      'hello',
    );
    expect(container.querySelector('[role="treeitem"]')?.getAttribute('tabindex')).toBe('0');
  });

  test('renders an object with key labels', () => {
    const { container } = render(JsonViewer, { value: { name: 'Alice', age: 30 } });
    const keys = Array.from(container.querySelectorAll('.cinder-json-viewer__key'));
    const labels = keys.map((k) => k.textContent?.trim());
    expect(labels).toContain('name:');
    expect(labels).toContain('age:');
  });

  test('key label for an expandable node sits INSIDE the toggle button (focus ring covers the full row)', () => {
    // The nested object means the root is expandable. Its key label (the property
    // name) must be a child of the .cinder-json-viewer__toggle button so that
    // the focus ring drawn on the button surrounds the key text as well.
    const { container } = render(JsonViewer, { value: { config: { a: 1 } } });
    // Find the toggle button for the nested expandable node whose key is "config"
    const toggleButtons = Array.from(container.querySelectorAll('.cinder-json-viewer__toggle'));
    const configButton = toggleButtons.find(
      (button) =>
        button.querySelector('.cinder-json-viewer__key')?.textContent?.trim() === 'config:',
    );
    expect(configButton).not.toBeNull();
    // The key span must be a DESCENDANT of the button, not a sibling
    const keySpan = configButton?.querySelector('.cinder-json-viewer__key');
    expect(keySpan).not.toBeNull();
    expect(keySpan?.textContent?.trim()).toBe('config:');
  });

  test('toggle button aria-label includes the key name for an expandable node', () => {
    const { container } = render(JsonViewer, { value: { items: [1, 2, 3] } });
    const toggleButtons = Array.from(container.querySelectorAll('.cinder-json-viewer__toggle'));
    const itemsButton = toggleButtons.find((button) =>
      button.getAttribute('aria-label')?.startsWith('items:'),
    );
    expect(itemsButton).not.toBeNull();
    expect(itemsButton?.getAttribute('aria-label')).toBe('items: array, 3 items');
  });

  test('only the root expandable treeitem is tabbable', () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const treeItems = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const tabbableTreeItems = treeItems.filter((item) => item.getAttribute('tabindex') === '0');

    expect(tabbableTreeItems).toHaveLength(1);
    expect(tabbableTreeItems[0]?.getAttribute('aria-label')).toBe('object, 1 item');
    const nestedToggle = treeItems.find((item) =>
      item.getAttribute('aria-label')?.startsWith('config:'),
    );
    expect(nestedToggle?.getAttribute('tabindex')).toBe('-1');
  });

  test('expanded child groups are nested inside their owning treeitem', () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const rootTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-label="object, 1 item"]',
    )!;
    const childGroup = rootTreeItem.querySelector('.cinder-json-viewer__children[role="group"]');

    expect(childGroup).not.toBeNull();
  });

  test('ArrowRight on an expanded object moves focus to its first child', async () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const rootTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-label="object, 1 item"]',
    )!;

    rootTreeItem.focus();
    await fireEvent.keyDown(rootTreeItem, { key: 'ArrowRight' });

    expect(document.activeElement?.getAttribute('aria-label')).toBe('config: object, 1 item');
  });

  test('ArrowLeft on a leaf moves focus to its parent treeitem', async () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const rootTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-label="object, 1 item"]',
    )!;
    const configTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-label="config: object, 1 item"]',
    )!;
    rootTreeItem.focus();
    await fireEvent.keyDown(rootTreeItem, { key: 'ArrowRight' });
    configTreeItem.focus();
    await fireEvent.keyDown(configTreeItem, { key: 'ArrowRight' });
    const nestedTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-level="3"]',
    )!;
    nestedTreeItem.focus();
    await fireEvent.keyDown(nestedTreeItem, { key: 'ArrowLeft' });

    expect(document.activeElement).toBe(configTreeItem);
  });

  test('does not expose selection state without a selection model', () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const treeItems = Array.from(container.querySelectorAll('[role="treeitem"]'));

    expect(treeItems.length).toBeGreaterThan(0);
    expect(treeItems.every((item) => item.getAttribute('aria-selected') === null)).toBe(true);
  });

  test('Enter and Space toggle a focused expandable treeitem', async () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const rootTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-label="object, 1 item"]',
    )!;

    rootTreeItem.focus();
    await fireEvent.keyDown(rootTreeItem, { key: 'Enter' });
    expect(rootTreeItem.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.keyDown(rootTreeItem, { key: ' ' });
    expect(rootTreeItem.getAttribute('aria-expanded')).toBe('true');
  });

  test('Space on a focused leaf treeitem prevents browser default scrolling', () => {
    const { container } = render(JsonViewer, {
      value: { config: { nested: true } },
      initialDepth: 999,
    });
    const leafTreeItem = container.querySelector<HTMLElement>('[role="treeitem"][aria-level="3"]')!;
    const event = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    });

    leafTreeItem.focus();
    leafTreeItem.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(leafTreeItem.getAttribute('aria-expanded')).toBeNull();
  });

  test('tree keydown does not synthesize a second toggle when the inner toggle button owns activation', async () => {
    const { container } = render(JsonViewer, { value: { config: { nested: true } } });
    const rootTreeItem = container.querySelector<HTMLElement>(
      '[role="treeitem"][aria-label="object, 1 item"]',
    )!;
    const toggle = rootTreeItem.querySelector<HTMLButtonElement>('.cinder-json-viewer__toggle')!;

    toggle.focus();
    await fireEvent.keyDown(toggle, { key: 'Enter' });
    expect(rootTreeItem.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.keyDown(toggle, { key: ' ' });
    expect(rootTreeItem.getAttribute('aria-expanded')).toBe('true');
  });

  test('ArrowDown moves focus to the next treeitem and clamps at the last item', async () => {
    const { container } = render(JsonViewer, { value: { a: 1, b: 2, c: 3 } });
    const items = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    expect(items).toHaveLength(4);

    items[0]!.focus();
    await fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]!);

    await fireEvent.keyDown(items[1]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[2]!);

    await fireEvent.keyDown(items[2]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[3]!);

    await fireEvent.keyDown(items[3]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[3]!);
  });

  test('ArrowUp moves focus to the previous treeitem and clamps at the first item', async () => {
    const { container } = render(JsonViewer, { value: { a: 1, b: 2, c: 3 } });
    const items = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    expect(items).toHaveLength(4);

    items[3]!.focus();
    await fireEvent.keyDown(items[3]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]!);

    await fireEvent.keyDown(items[2]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[1]!);

    await fireEvent.keyDown(items[1]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]!);

    await fireEvent.keyDown(items[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]!);
  });

  test('Home focuses the first treeitem', async () => {
    const { container } = render(JsonViewer, { value: { a: 1, b: 2, c: 3 } });
    const items = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));

    items[2]!.focus();
    await fireEvent.keyDown(items[2]!, { key: 'Home' });

    expect(document.activeElement).toBe(items[0]!);
  });

  test('End focuses the last treeitem', async () => {
    const { container } = render(JsonViewer, { value: { a: 1, b: 2, c: 3 } });
    const items = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));

    items[1]!.focus();
    await fireEvent.keyDown(items[1]!, { key: 'End' });

    expect(document.activeElement).toBe(items[items.length - 1]!);
  });

  test('renders an array with index labels', () => {
    const { container } = render(JsonViewer, { value: [10, 20, 30] });
    const keys = Array.from(container.querySelectorAll('.cinder-json-viewer__key'));
    const labels = keys.map((k) => k.textContent?.trim());
    expect(labels).toEqual(['0:', '1:', '2:']);
  });

  test('shows the too-large fallback above maxBytes', () => {
    const big = 'x'.repeat(2000);
    const { container } = render(JsonViewer, { value: big, maxBytes: 100 });
    expect(container.querySelector('.cinder-json-viewer__fallback')).not.toBeNull();
  });

  test('renders the too-deep marker beyond maxDepth', () => {
    const deep: Record<string, unknown> = {};
    let cursor: Record<string, unknown> = deep;
    for (let i = 0; i < 6; i++) {
      const next: Record<string, unknown> = {};
      cursor['nested'] = next;
      cursor = next;
    }
    const { container } = render(JsonViewer, { value: deep, maxDepth: 3, initialDepth: 999 });
    expect(container.querySelector('.cinder-json-viewer__too-deep')).not.toBeNull();
  });

  test('root too-deep marker remains tabbable', () => {
    const { container } = render(JsonViewer, {
      value: { nested: true },
      maxDepth: 0,
      initialDepth: 999,
    });
    const root = container.querySelector('[role="treeitem"]');
    expect(root?.querySelector('.cinder-json-viewer__too-deep')).not.toBeNull();
    expect(root?.getAttribute('tabindex')).toBe('0');
  });
});

describe('JsonViewer — unserializable fallback', () => {
  // JSON.stringify throws on circular refs and BigInt. The viewer must show a
  // clear "can't be serialized" message, never a garbage "~Infinity KB" size.
  test('circular reference shows the unserializable fallback, not a size error', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const { container } = render(JsonViewer, { value: circular });
    const fallback = container.querySelector('.cinder-json-viewer__fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain("can't be serialized");
    expect(fallback?.textContent).not.toContain('Infinity');
    expect(fallback?.textContent).not.toContain('NaN');
  });

  test('BigInt value shows the unserializable fallback', () => {
    const { container } = render(JsonViewer, { value: { big: 10n } });
    const fallback = container.querySelector('.cinder-json-viewer__fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain("can't be serialized");
  });

  test.each([
    ['undefined', undefined],
    ['a symbol', Symbol('x')],
    ['a function', () => 'noop'],
  ])(
    '%s (JSON.stringify returns undefined, not a throw) shows the unserializable fallback',
    (_label, value) => {
      const { container } = render(JsonViewer, { value });
      const fallback = container.querySelector('.cinder-json-viewer__fallback');
      expect(fallback).not.toBeNull();
      expect(fallback?.textContent).toContain("can't be serialized");
      expect(fallback?.textContent).not.toContain('Infinity');
      expect(fallback?.textContent).not.toContain('undefined KB');
    },
  );

  test('a genuinely oversized payload still shows the size-based fallback', () => {
    const big = { blob: 'x'.repeat(2048) };
    const { container } = render(JsonViewer, { value: big, maxBytes: 100 });
    const fallback = container.querySelector('.cinder-json-viewer__fallback');
    expect(fallback?.textContent).toContain('too large');
    expect(fallback?.textContent).not.toContain('Infinity');
  });

  test('the too-large message names sizes under 1 KB in bytes, not as 0 KB', () => {
    const big = { blob: 'x'.repeat(300) };
    const { container } = render(JsonViewer, { value: big, maxBytes: 256 });
    const message = container.querySelector('.cinder-json-viewer__fallback')?.textContent ?? '';
    expect(message).toContain('~311 B; cap is 256 B');
    expect(message).not.toContain('0 KB');
  });

  test('a short string without spaces is marked unbreakable, and prose is not', () => {
    const { container } = render(JsonViewer, {
      value: { startedAt: '2025-05-12T15:30:42.811Z', note: 'a sentence with several words in it' },
      initialDepth: 2,
    });
    const values = [...container.querySelectorAll('.cinder-json-viewer__value')];
    expect(values[0]?.hasAttribute('data-cinder-unbreakable')).toBe(true);
    expect(values[1]?.hasAttribute('data-cinder-unbreakable')).toBe(false);
  });
});

describe('JsonViewer — collapsed summary, large arrays and abbreviation', () => {
  test('a collapsed node reads "… N items" between its braces', () => {
    const { container } = render(JsonViewer, { value: { attachments: [1, 2] }, initialDepth: 1 });
    const summary = container.querySelector('.cinder-json-viewer__summary');
    expect(summary?.textContent).toBe('… 2 items');
    expect(summary?.parentElement?.textContent).toContain('[');
  });

  test('an array above largeArrayAbove shows its first two items and how many more there are', () => {
    const value = { items: Array.from({ length: 2140 }, (_, index) => ({ sku: `SKU-${index}` })) };
    const { container } = render(JsonViewer, { value, largeArrayAbove: 50, initialDepth: 2 });
    const omitted = container.querySelector('.cinder-json-viewer__omitted');
    expect(omitted?.textContent).toBe('… 2,138 more');
    const itemsNode = container.querySelector(
      '[role="treeitem"][aria-label="items: array, 2140 items"]',
    );
    expect(itemsNode).not.toBeNull();
    expect(itemsNode?.querySelectorAll('[role="treeitem"][aria-level="3"]').length).toBe(2);
  });

  test('an array at or under largeArrayAbove shows every item', () => {
    const { container } = render(JsonViewer, {
      value: { items: [1, 2, 3] },
      largeArrayAbove: 3,
    });
    expect(container.querySelector('.cinder-json-viewer__omitted')).toBeNull();
    expect(container.textContent).toContain('3');
  });

  test('no limit shows every item of a large array', () => {
    const { container } = render(JsonViewer, {
      value: { items: Array.from({ length: 200 }, (_, i) => i) },
    });
    expect(container.querySelector('.cinder-json-viewer__omitted')).toBeNull();
  });

  test('maxKeyLength and maxStringLength cut long names and values with an ellipsis', () => {
    const { container } = render(JsonViewer, {
      value: { ['k'.repeat(50)]: 'v'.repeat(50) },
      maxKeyLength: 10,
      maxStringLength: 12,
      initialDepth: 2,
    });
    const key = container.querySelector('.cinder-json-viewer__key');
    const value = container.querySelector('.cinder-json-viewer__value');
    expect(key?.textContent).toBe(`${'k'.repeat(10)}…:`);
    expect(value?.textContent?.trim()).toBe(`"${'v'.repeat(12)}…"`);
  });
});
