/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: FeedEvent } = await import('./feed-event.svelte');

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
    setup: () => {},
  }));
}

const iconSnippet = textSnippet('icon-content');
const childrenSnippet = textSnippet('event-content');

const baseProps = {
  datetime: '2026-05-12T14:30:00Z',
  icon: iconSnippet,
  children: childrenSnippet,
  timestamp: '2m ago',
};

describe('FeedEvent', () => {
  test('renders an <li> element with cinder-feed-event class', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const root = container.querySelector('.cinder-feed-event');
    expect(root).not.toBeNull();
    expect(root?.tagName).toBe('LI');
  });

  test('default variant is icon — sets data-cinder-variant="icon"', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const root = container.querySelector('.cinder-feed-event');
    expect(root?.getAttribute('data-cinder-variant')).toBe('icon');
  });

  test('variant="minimal" sets data-cinder-variant="minimal"', () => {
    const { container } = render(FeedEvent, {
      props: {
        datetime: '2026-05-12T14:30:00Z',
        variant: 'minimal',
        children: childrenSnippet,
        timestamp: '2m ago',
      },
    });
    const root = container.querySelector('.cinder-feed-event');
    expect(root?.getAttribute('data-cinder-variant')).toBe('minimal');
  });

  test('renders a <time> element with the supplied datetime attribute', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const time = container.querySelector('time');
    expect(time).not.toBeNull();
    expect(time?.getAttribute('datetime')).toBe('2026-05-12T14:30:00Z');
  });

  test('plain-text timestamp renders inside the <time> element', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const time = container.querySelector('time.cinder-feed-event-time');
    expect(time).not.toBeNull();
    expect(time?.textContent).toContain('2m ago');
  });

  test('body children render inside .cinder-feed-event-content', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const content = container.querySelector('.cinder-feed-event-content');
    expect(content).not.toBeNull();
    expect(content?.textContent).toContain('event-content');
  });

  test('omitting the visible label falls back to the raw datetime (SSR-deterministic)', () => {
    const { container } = render(FeedEvent, {
      props: {
        datetime: '2026-05-12T14:30:00Z',
        icon: iconSnippet,
        children: childrenSnippet,
      },
    });
    const time = container.querySelector('time.cinder-feed-event-time');
    // No locale/timezone formatting — the deterministic fallback is the ISO value.
    expect(time?.textContent?.trim()).toBe('2026-05-12T14:30:00Z');
    expect(time?.getAttribute('datetime')).toBe('2026-05-12T14:30:00Z');
  });

  test('timestampLabel snippet takes precedence over the timestamp string', () => {
    const { container } = render(FeedEvent, {
      props: {
        ...baseProps,
        timestamp: 'plain-text-label',
        timestampLabel: textSnippet('rich-label'),
      },
    });
    const time = container.querySelector('time.cinder-feed-event-time');
    expect(time?.textContent).toContain('rich-label');
    expect(time?.textContent).not.toContain('plain-text-label');
  });

  test('an explicit empty timestamp string renders empty, not the datetime fallback', () => {
    // timestamp="" is a deliberate "no visible label" — honor it rather than
    // treating it as omitted and substituting the ISO datetime.
    const { container } = render(FeedEvent, {
      props: {
        datetime: '2026-05-12T14:30:00Z',
        icon: iconSnippet,
        children: childrenSnippet,
        timestamp: '',
      },
    });
    const time = container.querySelector('time.cinder-feed-event-time');
    expect(time?.textContent?.trim()).toBe('');
    expect(time?.getAttribute('datetime')).toBe('2026-05-12T14:30:00Z');
  });

  test('omitting children renders no .cinder-feed-event-content wrapper (no layout gap)', () => {
    const { container } = render(FeedEvent, {
      props: { datetime: '2026-05-12T14:30:00Z', icon: iconSnippet, timestamp: '2m ago' },
    });
    expect(container.querySelector('.cinder-feed-event-content')).toBeNull();
    // The time still renders.
    expect(container.querySelector('time.cinder-feed-event-time')?.textContent).toContain('2m ago');
  });

  test('icon snippet renders inside the rail when variant is icon', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const rail = container.querySelector('.cinder-feed-event-rail');
    expect(rail).not.toBeNull();
    const iconEl = rail?.querySelector('.cinder-feed-event-icon');
    expect(iconEl).not.toBeNull();
    expect(iconEl?.textContent).toContain('icon-content');
  });

  test('minimal variant renders dot and not icon snippet content', () => {
    const { container } = render(FeedEvent, {
      props: {
        datetime: '2026-05-12T14:30:00Z',
        variant: 'minimal',
        children: childrenSnippet,
        timestamp: '2m ago',
      },
    });
    const rail = container.querySelector('.cinder-feed-event-rail');
    expect(rail?.querySelector('.cinder-feed-event-dot')).not.toBeNull();
    expect(rail?.querySelector('.cinder-feed-event-icon')).toBeNull();
    expect(rail?.textContent?.trim()).toBe('');
  });

  test('rail wrapper has aria-hidden="true"', () => {
    const { container } = render(FeedEvent, { props: baseProps });
    const rail = container.querySelector('.cinder-feed-event-rail');
    expect(rail?.getAttribute('aria-hidden')).toBe('true');
  });

  test('rest attributes pass through to the <li>', () => {
    const { container } = render(FeedEvent, {
      props: { ...baseProps, id: 'event-1', 'data-testid': 'my-event' },
    });
    const root = container.querySelector('.cinder-feed-event');
    expect(root?.getAttribute('id')).toBe('event-1');
    expect(root?.getAttribute('data-testid')).toBe('my-event');
  });

  test('class prop merges with cinder-feed-event', () => {
    const { container } = render(FeedEvent, {
      props: { ...baseProps, class: 'custom-class' },
    });
    const root = container.querySelector('.cinder-feed-event');
    expect(root?.classList.contains('cinder-feed-event')).toBe(true);
    expect(root?.classList.contains('custom-class')).toBe(true);
  });

  test('owned data-cinder-variant wins over consumer-supplied value via rest props', () => {
    const { container } = render(FeedEvent, {
      props: {
        ...baseProps,
        'data-cinder-variant': 'minimal',
      },
    });
    const root = container.querySelector('.cinder-feed-event');
    expect(root?.getAttribute('data-cinder-variant')).toBe('icon');
  });
});

describe('FeedEvent marker', () => {
  const stylesheet = Bun.file(new URL('./feed-event.css', import.meta.url)).text();

  test('the marker sets the size of the glyph it holds, so an svg fills a 16px box', async () => {
    const css = await stylesheet;
    const rule = css.slice(css.indexOf('.cinder-feed-event-icon > :where(svg) {'));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toContain('inline-size: 1rem');
    expect(body).toContain('block-size: 1rem');
  });

  test('the connector reads as a rule on the strong border and never as a raw pixel', async () => {
    const css = await stylesheet;
    const rule = css.slice(css.indexOf('.cinder-feed-event::after {'));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toContain('inline-size: var(--cinder-border-width)');
    expect(body).toContain('background: var(--cinder-border-strong)');
  });

  test('a minimal row runs its connector from the dot, not from the rail box', async () => {
    const css = await stylesheet;
    const rule = css.slice(
      css.indexOf(".cinder-feed-event[data-cinder-variant='minimal']::after {"),
    );
    const body = rule.slice(0, rule.indexOf('}\n'));
    expect(body.replaceAll(/\s+/g, ' ')).toContain(
      'var(--cinder-feed-event-rail-size) + var(--_cinder-feed-event-dot-size)',
    );
  });

  test('the rail is lifted so its centre is the centre of the first line of text', async () => {
    const css = await stylesheet;
    expect(css).toContain(
      '--_cinder-feed-event-lift: calc((1lh - var(--cinder-feed-event-rail-size)) / 2)',
    );
    const rail = css.slice(css.indexOf('.cinder-feed-event-rail {'));
    expect(rail.slice(0, rail.indexOf('}'))).toContain(
      'margin-block-start: var(--_cinder-feed-event-lift)',
    );
  });
});

describe('FeedEvent tone is never colour alone', () => {
  test('a toned event carries the tone in words for assistive technology, a neutral one none', () => {
    const { icon: _icon, ...minimalProps } = baseProps;
    const toned = render(FeedEvent, {
      props: { ...minimalProps, variant: 'minimal', tone: 'warning' },
    });
    expect(
      toned.container.querySelector('.cinder-feed-event-content .cinder-sr-only')?.textContent,
    ).toBe('Warning:');
    const neutral = render(FeedEvent, {
      props: { ...minimalProps, variant: 'minimal' },
    });
    expect(
      neutral.container.querySelector('.cinder-feed-event-content .cinder-sr-only'),
    ).toBeNull();
  });
});

describe('FeedEvent connector and shapes', () => {
  test('the connector reaches a following dot and stops at a following icon', async () => {
    const css = await Bun.file(new URL('./feed-event.css', import.meta.url)).text();
    expect(css).toContain(
      ".cinder-feed-event:has(+ [data-cinder-variant='minimal'])[data-cinder-variant='icon']::after",
    );
    expect(css).toContain(
      ".cinder-feed-event:has(+ [data-cinder-variant='icon'])[data-cinder-variant='minimal']::after",
    );
  });

  test('warning and error markers have their own shapes, not only their own colours', async () => {
    const css = await Bun.file(new URL('./feed-event.css', import.meta.url)).text();
    expect(css).toMatch(/data-cinder-tone='warning'\] \.cinder-feed-event-dot \{[^}]*clip-path/);
    expect(css).toMatch(/data-cinder-tone='error'\] \.cinder-feed-event-dot \{[^}]*clip-path/);
  });
});

describe('FeedEvent marker ink', () => {
  test('every tone draws accent-contrast on its marker, never a per-status contrast token', async () => {
    const css = await Bun.file(new URL('./feed-event.css', import.meta.url)).text();
    expect(css).not.toMatch(/color: var\(--cinder-status-[a-z]+-contrast\)/);
    expect(css.match(/color: var\(--cinder-accent-contrast\)/g)?.length).toBe(4);
  });
});
