/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Hero } = await import('./hero.svelte');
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

describe('Hero', () => {
  test('is a section named by its level-one title', () => {
    const { container } = render(Hero, { title: 'Ship on Friday' });
    const section = required(container, 'section.cinder-hero');
    const heading = required(section, 'h1');
    expect(heading.textContent).toBe('Ship on Friday');
    expect(section.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  test('renders a level-two title, and falls back to level one for an untyped value', () => {
    const second = render(Hero, { title: 'Pricing', headingLevel: 2 });
    expect(second.container.querySelector('h2')).not.toBeNull();
    cleanup();
    // Parsed JSON is untyped, as a JavaScript or schema-driven caller's props are.
    const untyped = render(Hero, JSON.parse('{ "title": "Pricing", "headingLevel": 7 }'));
    expect(untyped.container.querySelector('h1')).not.toBeNull();
    expect(untyped.container.querySelector('h7')).toBeNull();
  });

  test('draws no wrapper for a region it was not given', () => {
    const { container } = render(Hero, { title: 'Ship on Friday' });
    for (const region of ['announcement', 'description', 'actions', 'extra', 'media', 'glow']) {
      expect(container.querySelector(`.cinder-hero__${region}`)).toBeNull();
    }
  });

  test('renders every region in reading order: announcement, title, description, actions, extra', () => {
    const { container } = render(Hero, {
      title: 'Ship on Friday',
      description: 'Deploys you can undo.',
      announcement: markup('<span>Version 2 is out</span>'),
      actions: markup('<a href="/start">Start</a>'),
      children: markup('<span>No card needed</span>'),
    });
    const copy = required(container, '.cinder-hero__copy');
    const order = [...copy.children].map((child) => child.className || child.tagName);
    expect(order).toEqual([
      'cinder-hero__announcement',
      'cinder-hero__title',
      'cinder-hero__description',
      'cinder-hero__actions',
      'cinder-hero__extra',
    ]);
  });

  test('puts media after the copy, framed when asked, and marks the split side', () => {
    const { container } = render(Hero, {
      title: 'Ship on Friday',
      layout: 'split',
      mediaPlacement: 'start',
      mediaFrame: 'framed',
      media: markup('<img src="data:image/png;base64," alt="The deploy dashboard" />'),
    });
    const section = required(container, '.cinder-hero');
    expect(section.dataset['cinderLayout']).toBe('split');
    expect(section.dataset['cinderMediaPlacement']).toBe('start');
    const media = required(section, '.cinder-hero__inner > .cinder-hero__media');
    expect(media.dataset['cinderFrame']).toBe('framed');
    expect(media.previousElementSibling?.className).toBe('cinder-hero__copy');
    expect(required(media, 'img').getAttribute('alt')).toBe('The deploy dashboard');
  });

  test('sets no media side outside the split layout', () => {
    const { container } = render(Hero, { title: 'Ship on Friday', mediaPlacement: 'start' });
    expect(required(container, '.cinder-hero').hasAttribute('data-cinder-media-placement')).toBe(
      false,
    );
  });

  test('lays backdrop media behind the copy, outside the content column', () => {
    const { container } = render(Hero, {
      title: 'Ship on Friday',
      layout: 'backdrop',
      media: markup('<img src="data:image/png;base64," alt="" />'),
    });
    const section = required(container, '.cinder-hero');
    expect(section.querySelector('.cinder-hero__media')).toBeNull();
    const backdrop = required(section, ':scope > .cinder-hero__backdrop');
    expect(backdrop.querySelector('img')).not.toBeNull();
  });

  test('hides the glow from assistive technology', () => {
    const { container } = render(Hero, { title: 'Ship on Friday', tone: 'glow' });
    const glow = required(container, '.cinder-hero__glow');
    expect(glow.getAttribute('aria-hidden')).toBe('true');
    expect(required(container, '.cinder-hero').dataset['cinderTone']).toBe('glow');
  });

  test('merges a custom class and passes other attributes through', () => {
    const { container } = render(Hero, {
      title: 'Ship on Friday',
      class: 'landing-hero',
      id: 'top',
    });
    const section = required(container, '.cinder-hero');
    expect(section.classList.contains('landing-hero')).toBe(true);
    expect(section.id).toBe('top');
  });

  test('the glow fades out before it reaches the hero edge, so it never shows as a tinted rectangle', async () => {
    const css = await Bun.file(new URL('./hero.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-hero__glow \{[^}]*mask-image: linear-gradient\(to bottom, transparent, canvas 35%, canvas 65%, transparent\)/,
    );
  });

  test('the actions row and its children never claim more than the hero box', async () => {
    const css = await Bun.file(new URL('./hero.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-hero__actions \{[^}]*min-inline-size: 0;[^}]*max-inline-size: 100%;/s,
    );
    expect(css).toMatch(
      /\.cinder-hero__actions > \* \{[^}]*min-inline-size: 0;[^}]*max-inline-size: 100%;/s,
    );
  });

  test('a badge inside the announcement pill is fully rounded like the pill', async () => {
    const css = await Bun.file(new URL('./hero.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-hero__announcement \.cinder-badge-group > \.cinder-badge \{[^}]*border-radius: var\(--cinder-radius-full\)/,
    );
  });
});

describe('Hero title settings', () => {
  /** The declarations of the first rule whose selector ends in `selector`, on one line each. */
  async function declarations(selector: string): Promise<string> {
    const css = await Bun.file(new URL('./hero.css', import.meta.url)).text();
    const start = css.indexOf(`${selector} {`);
    if (start === -1) throw new Error(`Expected a rule for ${selector}`);
    return css
      .slice(start, css.indexOf('}', start))
      .replaceAll(/\s+/g, ' ')
      .replaceAll('( ', '(')
      .replaceAll(' )', ')');
  }

  test('each title property is read with the value the title had before as its fallback', async () => {
    const title = await declarations('.cinder-hero__title');
    for (const declaration of [
      'font-family: var(--cinder-hero-title-font-family, inherit);',
      'font-size: var(--cinder-hero-title-font-size, clamp(var(--cinder-text-4xl), 7cqi, 3.75rem));',
      'font-weight: var(--cinder-hero-title-font-weight, var(--cinder-font-bold));',
      'letter-spacing: var(--cinder-hero-title-letter-spacing, var(--cinder-tracking-display));',
      'line-height: var(--cinder-hero-title-line-height, var(--cinder-leading-tight));',
    ]) {
      expect(title).toContain(declaration);
    }
    expect(title.match(/font-family:/g)).toHaveLength(1);
  });

  test('the width property caps the centred copy and falls back to the prose width', async () => {
    expect(
      await declarations("[data-cinder-layout='backdrop'])\n    .cinder-hero__copy"),
    ).toContain(
      'max-inline-size: var(--cinder-hero-title-max-inline-size, var(--cinder-content-width-prose));',
    );
    expect(await declarations('.cinder-hero__description')).toContain(
      'max-inline-size: var(--cinder-content-width-prose);',
    );
  });
});

describe('Hero framed media', () => {
  test('the media inside the framed tray draws no shadow of its own', async () => {
    const css = await Bun.file(new URL('./hero.css', import.meta.url)).text();
    const rule = css.match(/\[data-cinder-frame='framed'\] > :where\(\*\)\s*\{[^}]*\}/)?.[0];
    expect(rule).toContain('overflow: hidden');
    expect(rule).not.toContain('box-shadow');
  });
});
