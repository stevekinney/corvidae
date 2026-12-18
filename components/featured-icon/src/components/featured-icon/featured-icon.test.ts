/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Zap } = await import('@lucide/svelte/icons/zap');
const { default: FeaturedIcon } = await import('./featured-icon.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const { createRawSnippet } = await import('svelte');

afterEach(() => cleanup());

/** The root element, failing the test when it is missing. */
function root(container: ParentNode): HTMLElement {
  const element = container.querySelector<HTMLElement>('.cinder-featured-icon');
  if (element === null) throw new Error('Expected .cinder-featured-icon');
  return element;
}

describe('FeaturedIcon', () => {
  test('is decorative by default: hidden from assistive technology, with no role', () => {
    const { container } = render(FeaturedIcon, { icon: Zap });
    const element = root(container);
    expect(element.tagName).toBe('SPAN');
    expect(element.getAttribute('aria-hidden')).toBe('true');
    expect(element.hasAttribute('role')).toBe(false);
    expect(element.querySelector('svg')).not.toBeNull();
  });

  test('is an image named by its label, with the glyph still hidden', () => {
    const { container } = render(FeaturedIcon, { icon: Zap, label: 'Fast' });
    const element = root(container);
    expect(element.getAttribute('role')).toBe('img');
    expect(element.getAttribute('aria-label')).toBe('Fast');
    expect(element.hasAttribute('aria-hidden')).toBe(false);
    expect(element.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('treats an empty label as absent', () => {
    const { container } = render(FeaturedIcon, { icon: Zap, label: '' });
    const element = root(container);
    expect(element.getAttribute('aria-hidden')).toBe('true');
    expect(element.hasAttribute('role')).toBe(false);
    expect(element.hasAttribute('aria-label')).toBe(false);
  });

  test('defaults to accent, soft, square and md, and reflects each passed value', () => {
    const defaults = render(FeaturedIcon, { icon: Zap });
    const element = root(defaults.container);
    expect(element.dataset['cinderTone']).toBe('accent');
    expect(element.dataset['cinderAppearance']).toBe('soft');
    expect(element.dataset['cinderShape']).toBe('square');
    expect(element.dataset['cinderSize']).toBe('md');
    cleanup();

    const passed = render(FeaturedIcon, {
      icon: Zap,
      tone: 'danger',
      appearance: 'outline',
      shape: 'circle',
      size: 'xl',
    });
    const custom = root(passed.container);
    expect(custom.dataset['cinderTone']).toBe('danger');
    expect(custom.dataset['cinderAppearance']).toBe('outline');
    expect(custom.dataset['cinderShape']).toBe('circle');
    expect(custom.dataset['cinderSize']).toBe('xl');
  });

  test('falls back to the defaults for an untyped value out of range', () => {
    const props = JSON.parse(
      '{"tone":"pink","appearance":"glass","shape":"hexagon","size":"huge"}',
    ) as Record<string, string>;
    const { container } = render(FeaturedIcon, { icon: Zap, ...props });
    const element = root(container);
    expect(element.dataset['cinderTone']).toBe('accent');
    expect(element.dataset['cinderAppearance']).toBe('soft');
    expect(element.dataset['cinderShape']).toBe('square');
    expect(element.dataset['cinderSize']).toBe('md');
  });

  test('draws a snippet glyph in place of an icon, and merges a class', () => {
    const glyph = createRawSnippet(() => ({
      render: () => '<svg data-testid="glyph" viewBox="0 0 1 1"></svg>',
    }));
    const { container } = render(FeaturedIcon, { children: glyph, class: 'custom' });
    const element = root(container);
    expect(element.querySelectorAll('svg')).toHaveLength(1);
    expect(element.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(element.classList.contains('custom')).toBe(true);
    expect(element.classList.contains('cinder-featured-icon')).toBe(true);
  });

  test('keeps its accessibility wiring when the caller passes aria-hidden or role', () => {
    const { container } = render(FeaturedIcon, {
      icon: Zap,
      'aria-hidden': 'false',
      role: 'button',
    });
    const element = root(container);
    expect(element.getAttribute('aria-hidden')).toBe('true');
    expect(element.hasAttribute('role')).toBe(false);
  });
});

describe('solid ink', () => {
  test('every solid tone draws the same ink, accent-contrast, never a per-status contrast token', async () => {
    const css = await Bun.file(new URL('./featured-icon.css', import.meta.url)).text();
    expect(css).not.toMatch(/--_cinder-tone-contrast: var\(--cinder-status-/);
    for (const tone of ['accent', 'success', 'warning', 'danger']) {
      expect(css).toMatch(
        new RegExp(
          `data-cinder-tone='${tone}'\\] \\{[^}]*--_cinder-tone-contrast: var\\(--cinder-accent-contrast\\)`,
        ),
      );
    }
  });
});
