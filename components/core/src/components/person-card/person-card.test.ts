/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: PersonCard } = await import('./person-card.svelte');
const { default: Globe } = await import('@lucide/svelte/icons/globe');
const { default: Mail } = await import('@lucide/svelte/icons/mail');

afterEach(() => cleanup());

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('PersonCard', () => {
  test('renders the name as a level-three heading by default', () => {
    const { container } = render(PersonCard, { name: 'Ada Quill' });
    expect(required(container, 'h3').textContent?.trim()).toBe('Ada Quill');
  });

  test('headingLevel 2 gives an h2', () => {
    const { container } = render(PersonCard, { name: 'Ada Quill', headingLevel: 2 });
    expect(container.querySelector('h2')).not.toBeNull();
    expect(container.querySelector('h3')).toBeNull();
  });

  test('an untyped headingLevel outside 2 to 6 falls back to h3', () => {
    for (const headingLevel of [1, 9]) {
      const { container, unmount } = render(PersonCard, {
        name: 'Ada Quill',
        headingLevel: headingLevel as never,
      });
      expect(container.querySelector('h3')).not.toBeNull();
      expect(container.querySelector('h1')).toBeNull();
      expect(container.querySelector('h9')).toBeNull();
      unmount();
    }
  });

  test('renders the role and bio only when given, never as an empty paragraph', () => {
    const { container } = render(PersonCard, { name: 'Ada Quill' });
    expect(container.querySelector('p')).toBeNull();
    cleanup();
    const full = render(PersonCard, { name: 'Ada Quill', role: 'Founder', bio: 'Writes code.' });
    expect(required(full.container, '.cinder-person-card__role').textContent).toBe('Founder');
    expect(required(full.container, '.cinder-person-card__bio').textContent).toBe('Writes code.');
  });

  test('avatar media shows initials from the name, with no duplicate visually-hidden name', () => {
    const { container } = render(PersonCard, { name: 'Ada Quill' });
    expect(required(container, '.cinder-avatar__initials').textContent).toBe('AQ');
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent?.match(/Ada Quill/g)).toHaveLength(1);
  });

  test('avatar media draws an image with empty alt when avatarSrc is given', () => {
    const { container } = render(PersonCard, { name: 'Ada Quill', avatarSrc: '/ada.png' });
    const image = required(container, 'img');
    expect(image.getAttribute('src')).toBe('/ada.png');
    expect(image.getAttribute('alt')).toBe('');
  });

  test('portrait media with avatarSrc draws an empty-alt image in a 4 / 5 ratio box', () => {
    const { container } = render(PersonCard, {
      name: 'Ada Quill',
      media: 'portrait',
      avatarSrc: '/ada.png',
    });
    const image = required(container, 'img');
    expect(image.getAttribute('alt')).toBe('');
    expect(required(container, '.cinder-image').style.aspectRatio).toBe('4 / 5');
  });

  test('portrait media without avatarSrc draws the initials placeholder and no image', () => {
    const { container } = render(PersonCard, { name: 'Ada Quill', media: 'portrait' });
    expect(container.querySelector('img')).toBeNull();
    expect(
      required(container, '.cinder-person-card__portrait .cinder-avatar__initials').textContent,
    ).toBe('AQ');
  });

  test('a portrait that fails to load falls back to the initials', async () => {
    const { container } = render(PersonCard, {
      name: 'Ada Quill',
      media: 'portrait',
      avatarSrc: '/missing.png',
    });
    await fireEvent.error(required(container, 'img'));
    expect(container.querySelector('img')).toBeNull();
    expect(required(container, '.cinder-avatar__initials').textContent).toBe('AQ');
  });

  test('renders one icon-only link per link, named by its label', () => {
    const { container } = render(PersonCard, {
      name: 'Ada Quill',
      links: [
        { id: 'website', label: 'Ada Quill website', href: '#website', icon: Globe },
        { id: 'mail', label: 'Email Ada Quill', href: '#mail', icon: Mail },
      ],
    });
    const links = container.querySelectorAll('ul a');
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute('href')).toBe('#website');
    expect(links[0]?.getAttribute('aria-label')).toBe('Ada Quill website');
    expect(links[0]?.textContent?.trim()).toBe('');
    expect(required(links[0] as HTMLElement, 'svg').getAttribute('aria-hidden')).toBe('true');
  });

  test('empty or omitted links render no list', () => {
    const omitted = render(PersonCard, { name: 'Ada Quill' });
    expect(omitted.container.querySelector('ul')).toBeNull();
    cleanup();
    const empty = render(PersonCard, { name: 'Ada Quill', links: [] });
    expect(empty.container.querySelector('ul')).toBeNull();
  });

  test('a duplicate link id is dropped with a warning', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(PersonCard, {
        name: 'Ada Quill',
        links: [
          { id: 'a', label: 'First', href: '#1', icon: Globe },
          { id: 'a', label: 'Second', href: '#2', icon: Mail },
        ],
      });
      const links = container.querySelectorAll('ul a');
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute('aria-label')).toBe('First');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('resolves the alignment', () => {
    const align = (props: Record<string, unknown>) => {
      const { container, unmount } = render(PersonCard, { name: 'Ada Quill', ...props });
      const value = required(container, '.cinder-person-card').getAttribute('data-cinder-align');
      unmount();
      return value;
    };
    expect(align({})).toBe('center');
    expect(align({ layout: 'horizontal' })).toBe('start');
    expect(align({ layout: 'horizontal', align: 'center' })).toBe('start');
    expect(align({ media: 'portrait' })).toBe('start');
    expect(align({ media: 'portrait', align: 'center' })).toBe('center');
    expect(align({ align: 'start' })).toBe('start');
  });

  test('forwards rest attributes and class to the root', () => {
    const { container } = render(PersonCard, {
      name: 'Ada Quill',
      class: 'custom',
      'data-testid': 'card',
    });
    const root = required(container, '[data-testid="card"]');
    expect(root.tagName).toBe('ARTICLE');
    expect(root.classList.contains('cinder-person-card')).toBe(true);
    expect(root.classList.contains('custom')).toBe(true);
  });

  test('the stylesheet caps the portrait, scales its initials and pulls the link row back by the icon inset', () => {
    const css = readFileSync(new URL('./person-card.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cinder-person-card__portrait \{[^}]*max-inline-size: 24rem/);
    // The fallback is as unframed as a photo, and its initials stop at 3rem.
    expect(css).toMatch(/__placeholder \{[^}]*border: 0;[^}]*font-size: clamp\([^;]*14cqi, 3rem\)/);
    expect(css).toMatch(
      /\[data-cinder-align='start'\] \.cinder-person-card__links \{[^}]*margin-inline-start: calc\(-1 \* var\(--cinder-space-2\)\)/,
    );
  });
});

describe('PersonCard round four', () => {
  test('an icon-only link names itself to sight as well as to a screen reader', () => {
    const { container } = render(PersonCard, {
      name: 'Ada Quill',
      links: [{ id: 'site', label: 'Ada’s website', href: 'https://example.com', icon: Globe }],
    });
    const link = required(container, '.cinder-person-card__link');
    expect(link.getAttribute('aria-label')).toBe('Ada’s website');
    expect(link.getAttribute('title')).toBe('Ada’s website');
  });

  test('the initials tile has a line height of 1, so enlarged text cannot spill past it', () => {
    const css = readFileSync(new URL('./person-card.css', import.meta.url), 'utf8');
    expect(css).toMatch(/__placeholder \{[^}]*line-height: 1;/);
  });
});

describe('PersonCard stylesheet contract', () => {
  const css = Bun.file(new URL('./person-card.css', import.meta.url)).text();

  test('a portrait sits beside its text in a phone-width card instead of standing 400px tall', async () => {
    const text = await css;
    expect(text).toMatch(
      /@container \(min-inline-size: 20rem\) and \(max-inline-size: 30rem\) \{[^@]*data-cinder-media='portrait'\] \.cinder-person-card__layout \{[^}]*flex-direction: row/,
    );
  });

  test('a profile link grows to the touch target on a coarse pointer', async () => {
    const text = await css;
    expect(text).toMatch(
      /@media \(pointer: coarse\) \{\s*\.cinder-person-card__link \{[^}]*var\(--cinder-touch-target-min\)/,
    );
  });
});
