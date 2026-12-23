/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: CallToAction } = await import('./call-to-action.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const { createRawSnippet } = await import('svelte');

afterEach(() => cleanup());

/** A Svelte 5 Snippet that renders one element of markup. */
function markup(html: string) {
  return createRawSnippet(() => ({ render: () => html }));
}

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('CallToAction', () => {
  test('is a section named by its level-two title', () => {
    const { container } = render(CallToAction, { title: 'Start today' });
    const section = required(container, 'section.cinder-call-to-action');
    const heading = required(section, 'h2');
    expect(heading.textContent).toBe('Start today');
    expect(section.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  test('renders levels three and four, and falls back to level two for an untyped value', () => {
    const third = render(CallToAction, { title: 'Start', headingLevel: 3 });
    expect(third.container.querySelector('h3')).not.toBeNull();
    cleanup();
    const fourth = render(CallToAction, { title: 'Start', headingLevel: 4 });
    expect(fourth.container.querySelector('h4')).not.toBeNull();
    cleanup();
    // Parsed JSON is untyped, so this reaches the component the way a CMS value would.
    const untyped = render(CallToAction, JSON.parse('{"title":"Start","headingLevel":7}'));
    expect(untyped.container.querySelector('h2')).not.toBeNull();
    expect(untyped.container.querySelector('h7')).toBeNull();
  });

  test('draws no wrapper for a region it was not given', () => {
    const { container } = render(CallToAction, { title: 'Start today' });
    for (const region of ['description', 'aside', 'actions', 'extra', 'media', 'glow']) {
      expect(container.querySelector(`.cinder-call-to-action__${region}`)).toBeNull();
    }
  });

  test('renders the copy, the actions, the small print and the media in reading order', () => {
    const { container } = render(CallToAction, {
      title: 'Start today',
      description: 'No card needed.',
      actions: markup('<a href="/start">Start</a>'),
      children: markup('<span>Free for five seats</span>'),
      media: markup('<img src="data:," alt="Preview" />'),
    });
    const content = required(container, '.cinder-call-to-action__content');
    expect([...content.children].map((child) => child.className)).toEqual([
      'cinder-call-to-action__copy',
      'cinder-call-to-action__aside',
    ]);
    const aside = required(content, '.cinder-call-to-action__aside');
    expect([...aside.children].map((child) => child.className)).toEqual([
      'cinder-call-to-action__actions',
      'cinder-call-to-action__extra',
    ]);
    const inner = required(container, '.cinder-call-to-action__inner');
    expect(inner.lastElementChild?.className).toBe('cinder-call-to-action__media');
    expect(required(container, 'a').textContent).toBe('Start');
  });

  test('is centred and plain by default, and reports the chosen layout and tone', () => {
    const fallback = render(CallToAction, { title: 'Start today' });
    const section = required(fallback.container, 'section');
    expect(section.getAttribute('data-cinder-layout')).toBe('centered');
    expect(section.getAttribute('data-cinder-tone')).toBe('plain');
    cleanup();
    const chosen = render(CallToAction, { title: 'Start', layout: 'split', tone: 'tint' });
    const tinted = required(chosen.container, 'section');
    expect(tinted.getAttribute('data-cinder-layout')).toBe('split');
    expect(tinted.getAttribute('data-cinder-tone')).toBe('tint');
  });

  test('draws its glow only on a panel, hidden from assistive technology', () => {
    const tint = render(CallToAction, { title: 'Start', tone: 'tint' });
    expect(tint.container.querySelector('.cinder-call-to-action__glow')).toBeNull();
    cleanup();
    const panel = render(CallToAction, { title: 'Start', tone: 'panel' });
    const glow = required(panel.container, '.cinder-call-to-action__glow');
    expect(glow.getAttribute('aria-hidden')).toBe('true');
  });

  test('merges a custom class and forwards other attributes to the section', () => {
    const { container } = render(CallToAction, {
      title: 'Start today',
      class: 'my-custom-class',
      id: 'closing',
    });
    const section = required(container, 'section');
    expect(section.classList.contains('cinder-call-to-action')).toBe(true);
    expect(section.classList.contains('my-custom-class')).toBe(true);
    expect(section.id).toBe('closing');
  });

  test('the actions row and its children never claim more than the section box', async () => {
    const css = await Bun.file(new URL('./call-to-action.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-call-to-action__actions \{[^}]*min-inline-size: 0;[^}]*max-inline-size: 100%;/s,
    );
    expect(css).toMatch(
      /\.cinder-call-to-action__actions > \* \{[^}]*min-inline-size: 0;[^}]*max-inline-size: 100%;/s,
    );
  });

  test('no font-family uses the heading weight token', async () => {
    const css = await Bun.file(new URL('./call-to-action.css', import.meta.url)).text();
    expect(css).not.toMatch(/font-family:[^;]*--cinder-font-heading/);
  });
});
