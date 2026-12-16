/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: BadgeGroup } = await import('./badge-group.svelte');

afterEach(() => cleanup());

const BADGE = 'New';
const MESSAGE = 'We just shipped audit logs';

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

/** The accessible text of a node, with whitespace collapsed. */
function nameOf(element: HTMLElement): string {
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('BadgeGroup', () => {
  test('a linked pill is one anchor named by the badge, then the message', () => {
    const { container } = render(BadgeGroup, { badge: BADGE, message: MESSAGE, href: '#logs' });
    const anchors = container.querySelectorAll('a');
    expect(anchors).toHaveLength(1);
    const anchor = required(container, 'a');
    expect(anchor.getAttribute('href')).toBe('#logs');
    expect(nameOf(anchor)).toBe(`${BADGE} ${MESSAGE}`);
    const arrow = required(anchor, '.cinder-badge-group__arrow');
    expect(arrow.getAttribute('aria-hidden')).toBe('true');
    expect(anchor.querySelector('.cinder-badge a, .cinder-badge button')).toBeNull();
  });

  test('a static pill has no anchor, no arrow and no tab stop', () => {
    const { container } = render(BadgeGroup, { badge: BADGE, message: MESSAGE });
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('.cinder-badge-group__arrow')).toBeNull();
    const pill = required(container, '.cinder-badge-group');
    expect(pill.hasAttribute('tabindex')).toBe(false);
    expect(pill.hasAttribute('data-cinder-interactive')).toBe(false);
  });

  test('an empty href renders a static pill', () => {
    const { container } = render(BadgeGroup, { badge: BADGE, message: MESSAGE, href: '' });
    expect(container.querySelector('a')).toBeNull();
  });

  test('badgePlacement end keeps the badge first in the DOM and defaults to start', () => {
    const start = render(BadgeGroup, { badge: BADGE, message: MESSAGE, href: '#logs' });
    expect(required(start.container, '.cinder-badge-group').dataset['cinderBadgePlacement']).toBe(
      'start',
    );
    cleanup();

    const end = render(BadgeGroup, {
      badge: BADGE,
      message: MESSAGE,
      href: '#logs',
      badgePlacement: 'end',
    });
    const pill = required(end.container, '.cinder-badge-group');
    expect(pill.dataset['cinderBadgePlacement']).toBe('end');
    expect(pill.firstElementChild?.classList.contains('cinder-badge')).toBe(true);
    expect(nameOf(pill)).toBe(`${BADGE} ${MESSAGE}`);
  });

  test('defaults to accent and md, reflects its props, and hands them to the inner badge', () => {
    const defaults = render(BadgeGroup, { badge: BADGE, message: MESSAGE });
    const pill = required(defaults.container, '.cinder-badge-group');
    expect(pill.dataset['cinderTone']).toBe('accent');
    expect(pill.dataset['cinderSize']).toBe('md');
    expect(required(pill, '.cinder-badge').dataset['cinderVariant']).toBe('accent');
    cleanup();

    const passed = render(BadgeGroup, {
      badge: BADGE,
      message: MESSAGE,
      tone: 'danger',
      size: 'sm',
    });
    const custom = required(passed.container, '.cinder-badge-group');
    expect(custom.dataset['cinderTone']).toBe('danger');
    expect(custom.dataset['cinderSize']).toBe('sm');
    const badge = required(custom, '.cinder-badge');
    expect(badge.dataset['cinderVariant']).toBe('danger');
    expect(badge.dataset['cinderSize']).toBe('sm');
  });

  test('falls back to the defaults for an untyped value out of range', () => {
    const props = JSON.parse('{"tone":"pink","size":"huge","badgePlacement":"middle"}') as Record<
      string,
      string
    >;
    const { container } = render(BadgeGroup, { badge: BADGE, message: MESSAGE, ...props });
    const pill = required(container, '.cinder-badge-group');
    expect(pill.dataset['cinderTone']).toBe('accent');
    expect(pill.dataset['cinderSize']).toBe('md');
    expect(pill.dataset['cinderBadgePlacement']).toBe('start');
  });

  test('a linked pill has one tab stop: the anchor, and the badge adds none', () => {
    const { container } = render(BadgeGroup, { badge: BADGE, message: MESSAGE, href: '#logs' });
    const stops = container.querySelectorAll('a[href], button, [tabindex]');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(required(container, 'a'));
    required(container, 'a').focus();
    expect(document.activeElement).toBe(required(container, 'a'));
  });

  test('target _blank adds noopener noreferrer, keeping a rel the caller passed', () => {
    // `target` is also a Svelte mount option, so these props go under `props`.
    const bare = render(BadgeGroup, {
      props: { badge: BADGE, message: MESSAGE, href: 'https://example.com', target: '_blank' },
    });
    expect(required(bare.container, 'a').getAttribute('rel')).toBe('noopener noreferrer');
    cleanup();

    const own = render(BadgeGroup, {
      props: {
        badge: BADGE,
        message: MESSAGE,
        href: 'https://example.com',
        target: '_blank',
        rel: 'author',
      },
    });
    expect(required(own.container, 'a').getAttribute('rel')).toBe('author noopener noreferrer');
  });
});

describe('BadgeGroup stylesheet: the pill and the badge inside it', () => {
  // Loupe audit round three: the grey pill sat within a few percent of the tone fills and, in the
  // dark scheme, of the page, so the group had no visible edge.
  test('the pill has a muted hairline rather than a transparent edge', async () => {
    const css = await Bun.file(new URL('./badge-group.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-badge-group \{[^}]*border: var\(--cinder-border-width\) solid var\(--cinder-border-muted\);/,
    );
  });

  // Paint cannot run here, so the rules are pinned.
  test('is fully round and keeps a neutral fill distinct from the pill', async () => {
    const css = await Bun.file(new URL('./badge-group.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-badge-group > \.cinder-badge \{\s*border-radius: var\(--cinder-radius-full\);/,
    );
    expect(css).toMatch(
      /\[data-cinder-variant='neutral'\],\s*\.cinder-badge-group > \.cinder-badge\[data-cinder-variant='info'\] \{\s*background: var\(--cinder-surface\);/,
    );
  });
});
