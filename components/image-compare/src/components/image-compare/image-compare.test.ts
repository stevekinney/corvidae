/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: ImageCompare } = await import('./image-compare.svelte');
const { default: BoundFixture } = await import('./image-compare-bound.fixture.svelte');

afterEach(() => cleanup());

const before = {
  src: 'data:image/png;base64,',
  alt: 'Checkout form, round 2',
  label: 'Round 2',
  caption: 'previous version',
};
const after = {
  src: 'data:image/png;base64,',
  alt: 'Checkout form, round 3',
  label: 'Round 3',
  caption: 'this round',
};

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

/** The inline style declaration `property` of an element, as Svelte's `style:` wrote it. */
function inlineStyle(element: Element, property: string): string {
  return (element as HTMLElement).style.getPropertyValue(property);
}

/** Text nodes and elements in DOM order, so "before" and "after" can be compared. */
function precedes(first: Node, second: Node): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** The element whose own text is `text`, inside `scope`. */
function byOwnText(scope: ParentNode, text: string): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>('*')].filter(
    (element) => element.children.length === 0 && element.textContent?.trim() === text,
  );
}

describe('ImageCompare', () => {
  test('difference overlays both images in the wipe frame with the requested offset', () => {
    const { container } = render(ImageCompare, {
      before,
      after,
      mode: 'difference',
      offset: { x: 4, y: -2 },
    });
    const layer = required(container, '[data-cinder-image-compare-layer="before"]');
    expect(layer.querySelector('img')?.getAttribute('alt')).toBe(before.alt);
    expect(inlineStyle(layer.querySelector('img')!, 'transform')).toBe('translate(4px, -2px)');
    expect(inlineStyle(layer, 'clip-path')).toBe('');
    expect(container.querySelector('input[type="range"]')).toBeNull();
  });
  test('the wipe root fills its container like the side-by-side frames, and scrolls a wider frame in the viewport', () => {
    const css = readFileSync(new URL('./image-compare.css', import.meta.url), 'utf8');
    expect(/\.cinder-image-compare\[data-cinder-mode='wipe'\]\s*\{/.test(css)).toBe(false);
    const viewport = /\.cinder-image-compare__viewport\s*\{([^}]*)\}/.exec(css)?.[1];
    expect(viewport).toContain('overflow: auto;');
  });

  test('the edge labels stick to the viewport, so the frame is clipped without scrolling', () => {
    const css = readFileSync(new URL('./image-compare.css', import.meta.url), 'utf8');
    const frame = /\.cinder-image-compare__frame\s*\{([^}]*)\}/.exec(css)?.[1];
    expect(frame).toContain('overflow: clip;');
    const label = /\.cinder-image-compare__edge-label\s*\{([^}]*)\}/.exec(css)?.[1];
    expect(label).toContain('position: sticky;');
    expect(label).toContain('border: var(--cinder-border-width) solid var(--cinder-border-muted);');
  });

  test('merges a custom class alongside cinder-image-compare', () => {
    const { container } = render(ImageCompare, { before, after, class: 'my-custom-class' });
    const root = required(container, '.cinder-image-compare');
    expect(root.classList.contains('my-custom-class')).toBe(true);
    expect(root.dataset['cinderMode']).toBe('side-by-side');
  });

  test.each(['side-by-side', 'wipe'] as const)('renders both images in %s mode', (mode) => {
    const { container } = render(ImageCompare, { before, after, mode });
    const images = [...container.querySelectorAll('img')];
    expect(images).toHaveLength(2);
    expect(new Set(images.map((image) => image.getAttribute('alt')))).toEqual(
      new Set(['Checkout form, round 2', 'Checkout form, round 3']),
    );
  });

  test('side by side, each image is a figure captioned by its label and caption', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'side-by-side' });
    const figures = [...container.querySelectorAll('figure')];
    expect(figures).toHaveLength(2);
    expect(
      figures.map((figure) => figure.querySelector('figcaption')?.textContent?.trim()),
    ).toEqual(['Round 2 previous version', 'Round 3 this round']);
    // Each scrolling pane is a focusable region named by its caption.
    for (const figure of figures) {
      const pane = required(figure, '.cinder-image-compare__pane');
      expect(pane.getAttribute('tabindex')).toBe('0');
      expect(pane.getAttribute('aria-labelledby')).toBe(
        figure.querySelector('figcaption')?.id ?? 'missing',
      );
    }
  });

  test('a caption without a detail reads only the label', () => {
    const { container } = render(ImageCompare, {
      before: { src: before.src, alt: before.alt, label: before.label },
      after,
    });
    expect(container.querySelector('figcaption')?.textContent?.trim()).toBe('Round 2');
  });

  test('side-by-side panes copy each other scroll offset', () => {
    const { container } = render(ImageCompare, { before, after });
    const [first, second] = [
      ...container.querySelectorAll<HTMLElement>('.cinder-image-compare__pane'),
    ];
    if (!first || !second) throw new Error('Expected two panes');
    first.scrollTop = 120;
    first.dispatchEvent(new Event('scroll'));
    expect(second.scrollTop).toBe(120);
    // The echo of that write does not send a value back to the pane the reader scrolled.
    second.dispatchEvent(new Event('scroll'));
    expect(first.scrollTop).toBe(120);
  });

  test('the wipe clips before to the position and puts the divider there', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'wipe', position: 0.3 });
    const layer = required(container, '[data-cinder-image-compare-layer="before"]');
    expect(inlineStyle(layer, 'clip-path')).toBe('inset(0 70% 0 0)');
    expect(layer.querySelector('img')?.getAttribute('alt')).toBe('Checkout form, round 2');
    const divider = required(container, '.cinder-image-compare__divider');
    expect(inlineStyle(divider, 'inset-inline-start')).toBe('30%');
  });

  test('the wipe slider is named, flanked by the labels, and reads the share of each', () => {
    const cases: Array<[number, string]> = [
      [0, 'All Round 3'],
      [1, 'All Round 2'],
      [0.5, 'Half Round 2, half Round 3'],
      [0.3, '30% Round 2, 70% Round 3'],
    ];
    for (const [position, valueText] of cases) {
      const { container, unmount } = render(ImageCompare, {
        before,
        after,
        mode: 'wipe',
        position,
      });
      const sliders = [...container.querySelectorAll<HTMLElement>('input[type="range"]')];
      expect(sliders).toHaveLength(1);
      const slider = sliders[0]!;
      expect(slider.getAttribute('aria-label')).toBe('Wipe position');
      expect(slider.getAttribute('aria-valuetext')).toBe(valueText);
      const control = required(container, '.cinder-image-compare__control');
      const [start] = byOwnText(control, 'Round 2');
      const [end] = byOwnText(control, 'Round 3');
      if (!start || !end) throw new Error('Expected both end labels');
      expect(precedes(start, slider)).toBe(true);
      expect(precedes(slider, end)).toBe(true);
      unmount();
    }
  });

  test('changing the slider writes the bound position; the handle is pointer-only', async () => {
    const { container, getByTestId } = render(BoundFixture, { initial: 0.5 });
    const slider = required(container, 'input[type="range"]');
    await fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(getByTestId('bound-position').textContent).toBe('0.51');
    await fireEvent.keyDown(slider, { key: 'Home' });
    expect(getByTestId('bound-position').textContent).toBe('0');
    const handle = required(container, '.cinder-image-compare__handle');
    expect(handle.getAttribute('aria-hidden')).toBe('true');
    expect(handle.hasAttribute('tabindex')).toBe(false);
  });

  test('the wipe viewport scrolls a wide frame, so it is a focusable region named by both labels', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'wipe' });
    const viewport = required(container, '.cinder-image-compare__viewport');
    expect(viewport.getAttribute('role')).toBe('region');
    expect(viewport.getAttribute('tabindex')).toBe('0');
    expect(viewport.getAttribute('aria-label')).toBe('Round 2 and Round 3');
  });

  test('without an offset the before image is not shifted', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'wipe' });
    const beforeImage = required(container, '.cinder-image-compare__image--before');
    expect(inlineStyle(beforeImage, 'transform')).toBe('');
  });

  test('offset shifts only the before image, and only in the wipe', () => {
    const offset = { x: 4, y: -2 };
    const wipe = render(ImageCompare, { before, after, mode: 'wipe', offset });
    const beforeImage = required(wipe.container, '.cinder-image-compare__image--before');
    const afterImage = required(wipe.container, '.cinder-image-compare__image--after');
    expect(inlineStyle(beforeImage, 'transform')).toBe('translate(4px, -2px)');
    expect(inlineStyle(afterImage, 'transform')).toBe('');
    wipe.unmount();

    const sideBySide = render(ImageCompare, { before, after, mode: 'side-by-side', offset });
    for (const image of sideBySide.container.querySelectorAll('img')) {
      expect(inlineStyle(image, 'transform')).toBe('');
    }
  });

  test('the wipe at the middle: one divider, one handle on it, edge labels, the slider', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'wipe', position: 0.5 });
    const frame = required(container, '.cinder-image-compare__frame');
    const dividers = frame.querySelectorAll<HTMLElement>('.cinder-image-compare__divider');
    expect(dividers).toHaveLength(1);
    expect(inlineStyle(dividers[0]!, 'inset-inline-start')).toBe('50%');
    const handles = frame.querySelectorAll<HTMLElement>('.cinder-image-compare__handle');
    expect(handles).toHaveLength(1);
    expect(handles[0]!.style.getPropertyValue('--_cinder-image-compare-position')).toBe('50%');
    const css = readFileSync(new URL('./image-compare.css', import.meta.url), 'utf8');
    expect(/\.cinder-image-compare__handle\s*\{[^}]*clamp\(/.test(css)).toBe(true);
    expect(handles[0]!.getAttribute('aria-hidden')).toBe('true');
    const edgeLabels = [
      ...frame.querySelectorAll<HTMLElement>('.cinder-image-compare__edge-label'),
    ];
    expect(edgeLabels.map((label) => label.textContent?.trim())).toEqual(['Round 2', 'Round 3']);
    for (const label of edgeLabels) expect(label.getAttribute('aria-hidden')).toBe('true');
    const slider = required(container, 'input[type="range"]');
    expect(slider.getAttribute('aria-label')).toBe('Wipe position');
    const control = required(container, '.cinder-image-compare__control');
    expect(precedes(byOwnText(control, 'Round 2')[0]!, slider)).toBe(true);
    expect(precedes(slider, byOwnText(control, 'Round 3')[0]!)).toBe(true);
  });

  test('a position outside 0 to 1 is clamped', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'wipe', position: 4 });
    const layer = required(container, '[data-cinder-image-compare-layer="before"]');
    expect(inlineStyle(layer, 'clip-path')).toBe('inset(0 0% 0 0)');
    expect(required(container, 'input[type="range"]').getAttribute('aria-valuetext')).toBe(
      'All Round 2',
    );
  });

  test('a side wiped out completely has its edge chip marked, and only that side', () => {
    const { container } = render(ImageCompare, { before, after, mode: 'wipe', position: 0 });
    const chips = [...container.querySelectorAll('.cinder-image-compare__edge-label')];
    expect(chips.map((chip) => chip.hasAttribute('data-cinder-wiped-out'))).toEqual([true, false]);
    const css = readFileSync(new URL('./image-compare.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\[data-cinder-wiped-out\]\s*\{\s*visibility: hidden;/);
  });

  test('the root fills its container, so a wrapper cannot shrink the wipe to its image', () => {
    const css = readFileSync(new URL('./image-compare.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-image-compare \{[^}]*inline-size: 100%;[^}]*max-inline-size: 100%/,
    );
  });

  test('an image that fails to load is replaced by its alt text, in both modes', async () => {
    for (const mode of ['side-by-side', 'wipe'] as const) {
      const { container } = render(ImageCompare, { before, after, mode });
      const images = [...container.querySelectorAll('img')];
      expect(images).toHaveLength(2);
      for (const image of images) await fireEvent.error(image);
      expect(container.querySelectorAll('img')).toHaveLength(0);
      const missing = [...container.querySelectorAll('.cinder-image-compare__missing')];
      const names = missing.map((node) => node.getAttribute('aria-label'));
      expect(names).toHaveLength(2);
      expect(names).toContain('Checkout form, round 2');
      expect(names).toContain('Checkout form, round 3');
      cleanup();
    }
  });
});
