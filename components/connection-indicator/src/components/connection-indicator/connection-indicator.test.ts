/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: ConnectionIndicator } = await import('./connection-indicator.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
// A top-level static import of 'svelte' resolves to svelte/index-server.js in Bun's
// non-browser environment, making `mount()` throw "not available on the server".
const { createRawSnippet } = await import('svelte');

/** Creates a Svelte 5 Snippet that renders text content. */
function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

const ALL_STATUSES = [
  'connecting',
  'live',
  'reconnecting',
  'polling',
  'stale',
  'out-of-date',
  'closed',
] as const;

/** The two states whose glyph is drawn by CSS (a dot, a ring) and not by an icon. */
const SHAPE_STATUSES = ['live', 'reconnecting', 'out-of-date'] as const;

describe('ConnectionIndicator', () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  test.each(ALL_STATUSES.map((status) => [status] as const))(
    'renders the cinder-connection-indicator root for status "%s"',
    (status) => {
      const { container } = render(ConnectionIndicator, { status });
      const root = container.querySelector('.cinder-connection-indicator');
      expect(root).not.toBeNull();
      expect(root?.getAttribute('data-cinder-status')).toBe(status);
    },
  );

  test.each([
    ['connecting', 'Connecting'],
    ['live', 'Live'],
    ['reconnecting', 'Reconnecting'],
    ['polling', 'Polling'],
    ['stale', 'Stale'],
    ['out-of-date', 'Out of date'],
    ['closed', 'Closed'],
  ] as const)('status "%s" renders the label "%s"', (status, expectedLabel) => {
    const { container } = render(ConnectionIndicator, { status });
    const label = container.querySelector('.cinder-connection-indicator__label');
    expect(label?.textContent?.trim()).toBe(expectedLabel);
  });

  test('every icon status renders a distinct icon, and live renders the dot and no icon', () => {
    const seenIconMarkup = new Set<string>();

    for (const status of ALL_STATUSES.filter(
      (candidate) => !(SHAPE_STATUSES as readonly string[]).includes(candidate),
    )) {
      const { container } = render(ConnectionIndicator, { status });
      const icon = container.querySelector('.cinder-connection-indicator__icon svg');
      expect(icon, `${status} icon`).not.toBeNull();
      expect(container.querySelector('.cinder-connection-indicator__dot')).toBeNull();
      const markup = icon?.outerHTML ?? '';
      expect(seenIconMarkup.has(markup)).toBe(false);
      seenIconMarkup.add(markup);
      cleanup();
    }

    const { container } = render(ConnectionIndicator, { status: 'live' });
    expect(container.querySelector('.cinder-connection-indicator__dot')).not.toBeNull();
    expect(container.querySelector('.cinder-connection-indicator__icon')).toBeNull();
    // The label still names the state, so dropping the glyph does not leave color alone to carry it.
    expect(
      container.querySelector('.cinder-connection-indicator__label')?.textContent?.trim(),
    ).toBe('Live');
  });

  test('root has role="status" with a computed accessible name', () => {
    const { container } = render(ConnectionIndicator, { status: 'live' });
    const root = container.querySelector('.cinder-connection-indicator');
    expect(root?.getAttribute('role')).toBe('status');
    expect(root?.getAttribute('aria-live')).toBe('polite');
    expect(root?.getAttribute('aria-atomic')).toBe('true');
    expect(root?.getAttribute('aria-label')).toBe('Connection: Live');
  });

  test('a custom label overrides the visible text and the accessible name', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'stale',
      label: 'Data may be out of date',
    });
    const root = container.querySelector('.cinder-connection-indicator');
    const label = container.querySelector('.cinder-connection-indicator__label');
    expect(label?.textContent?.trim()).toBe('Data may be out of date');
    expect(root?.getAttribute('aria-label')).toBe('Connection: Data may be out of date');
  });

  test('an explicit aria-label wins over the computed accessible name', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      'aria-label': 'Realtime feed connected',
    });
    const root = container.querySelector('.cinder-connection-indicator');
    expect(root?.getAttribute('aria-label')).toBe('Realtime feed connected');
  });

  test('a forwarded aria-labelledby is emitted and suppresses the computed aria-label', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      'aria-labelledby': 'feed-heading',
    });
    const root = container.querySelector('.cinder-connection-indicator');
    // The referenced element owns the accessible name, so the component must not
    // also emit its own aria-label (a self-authored name would win over the ref).
    expect(root?.getAttribute('aria-labelledby')).toBe('feed-heading');
    expect(root?.getAttribute('aria-label')).toBeNull();
  });

  test('a forwarded aria-labelledby is trimmed of surrounding whitespace before emitting', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      'aria-labelledby': '  feed-heading  ',
    });
    const root = container.querySelector('.cinder-connection-indicator');
    // Surrounding whitespace on an IDREF must not be emitted verbatim.
    expect(root?.getAttribute('aria-labelledby')).toBe('feed-heading');
    expect(root?.getAttribute('aria-label')).toBeNull();
  });

  test('a whitespace-only aria-labelledby is dropped and the computed aria-label is kept', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      'aria-labelledby': '   ',
    });
    const root = container.querySelector('.cinder-connection-indicator');
    expect(root?.getAttribute('aria-labelledby')).toBeNull();
    expect(root?.getAttribute('aria-label')).toBe('Connection: Live');
  });

  test('live renders a pulsing dot element', () => {
    const { container } = render(ConnectionIndicator, { status: 'live' });
    const dot = container.querySelector('.cinder-connection-indicator__dot');
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
  });

  test('only live and reconnecting render the dot', () => {
    for (const status of ALL_STATUSES.filter(
      (value) => value !== 'live' && value !== 'reconnecting',
    )) {
      const { container } = render(ConnectionIndicator, { status });
      expect(container.querySelector('.cinder-connection-indicator__dot')).toBeNull();
      cleanup();
    }
  });

  test('out-of-date renders a hollow ring, the word "Out of date", and neither a dot nor an icon', () => {
    const { container } = render(ConnectionIndicator, { status: 'out-of-date' });
    const root = container.querySelector('.cinder-connection-indicator');
    const ring = container.querySelector('.cinder-connection-indicator__ring');
    expect(root?.getAttribute('data-cinder-status')).toBe('out-of-date');
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.cinder-connection-indicator__dot')).toBeNull();
    expect(container.querySelector('.cinder-connection-indicator__icon')).toBeNull();
    expect(root?.getAttribute('aria-label')).toBe('Connection: Out of date');
  });

  test('no other status renders the ring', () => {
    for (const status of ALL_STATUSES.filter((value) => value !== 'out-of-date')) {
      const { container } = render(ConnectionIndicator, { status });
      expect(container.querySelector('.cinder-connection-indicator__ring'), status).toBeNull();
      cleanup();
    }
  });

  test('reconnecting is a still amber dot, not a spinning icon, and carries no attempt count', () => {
    const { container } = render(ConnectionIndicator, { status: 'reconnecting' });
    expect(container.querySelector('.cinder-connection-indicator__dot')).not.toBeNull();
    expect(container.querySelector('.cinder-connection-indicator__icon')).toBeNull();
    expect(container.querySelector('.cinder-connection-indicator__attempt')).toBeNull();
    const css = readFileSync(new URL('./connection-indicator.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\[data-cinder-status='reconnecting'\]\s+\.cinder-connection-indicator__dot\s*\{\s*--_cinder-connection-indicator-dot-color: var\(--cinder-status-warning-solid\);/,
    );
    // Only live pulses; the reconnecting dot is neither green nor animated.
    expect(css).not.toMatch(/reconnecting'\][^{]*\{[^}]*animation/);
  });

  test('reconnecting renders the attempt snippet content', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'reconnecting',
      attempt: textSnippet('attempt 3 of 5'),
    });
    const attemptEl = container.querySelector('.cinder-connection-indicator__attempt');
    expect(attemptEl).not.toBeNull();
    expect(attemptEl?.textContent).toContain('attempt 3 of 5');
  });

  test('the attempt snippet is ignored for non-reconnecting statuses', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      attempt: textSnippet('attempt 3 of 5'),
    });
    expect(container.querySelector('.cinder-connection-indicator__attempt')).toBeNull();
  });

  test('reconnecting without an attempt snippet renders no attempt element', () => {
    const { container } = render(ConnectionIndicator, { status: 'reconnecting' });
    expect(container.querySelector('.cinder-connection-indicator__attempt')).toBeNull();
  });

  test('polling differs from live in glyph, label, and data-cinder-status', () => {
    const { container: liveContainer } = render(ConnectionIndicator, { status: 'live' });
    const liveIcon = liveContainer.querySelector('.cinder-connection-indicator__icon');
    const liveLabel = liveContainer
      .querySelector('.cinder-connection-indicator__label')
      ?.textContent?.trim();
    cleanup();

    const { container: pollingContainer } = render(ConnectionIndicator, { status: 'polling' });
    const pollingIcon = pollingContainer.querySelector('.cinder-connection-indicator__icon svg');
    const pollingLabel = pollingContainer
      .querySelector('.cinder-connection-indicator__label')
      ?.textContent?.trim();
    const pollingRoot = pollingContainer.querySelector('.cinder-connection-indicator');

    // Live is the pulsing dot alone; polling keeps its icon and has no dot.
    expect(liveIcon).toBeNull();
    expect(pollingIcon).not.toBeNull();
    expect(pollingLabel).not.toBe(liveLabel);
    expect(pollingRoot?.getAttribute('data-cinder-status')).toBe('polling');
    expect(pollingContainer.querySelector('.cinder-connection-indicator__dot')).toBeNull();
  });

  test('merges a custom class alongside cinder-connection-indicator', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      class: 'my-custom-class',
    });
    const element = container.querySelector('.cinder-connection-indicator');
    expect(element?.getAttribute('class')).toContain('cinder-connection-indicator');
    expect(element?.getAttribute('class')).toContain('my-custom-class');
  });

  test('rest props are spread onto the root element', () => {
    const { container } = render(ConnectionIndicator, {
      status: 'live',
      id: 'my-connection-indicator',
    });
    expect(container.querySelector('#my-connection-indicator')).not.toBeNull();
  });

  // COR-2010 (B02, rows 76c and 77j): a bare 8px dot and a muted word, with no pill around them.
  describe('quiet style', () => {
    const css = readFileSync(new URL('./connection-indicator.css', import.meta.url), 'utf8');
    const block = (selector: string): string =>
      new RegExp(`${selector.replaceAll('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';

    test('the root has no pill: no background, padding or radius, and a muted word', () => {
      const root = block('.cinder-connection-indicator');
      expect(root).toContain('color: var(--cinder-text-muted)');
      expect(root).not.toContain('background');
      expect(root).not.toContain('padding');
      expect(root).not.toContain('border-radius');
    });

    test('live is an 8px green dot', () => {
      const dot = block('.cinder-connection-indicator__dot');
      expect(dot).toContain('inline-size: 0.5rem');
      expect(dot).toContain('block-size: 0.5rem');
      expect(dot).toContain(
        'background: var(--_cinder-connection-indicator-dot-color, var(--cinder-status-success-solid))',
      );
    });

    test('a glyph is a full 16px, and stale data takes the warning tone of its triangle', () => {
      const icon = block('.cinder-connection-indicator__icon');
      expect(icon).toContain('inline-size: 1rem');
      expect(icon).toContain('block-size: 1rem');
      expect(css).toMatch(
        /\[data-cinder-status='stale'\] \.cinder-connection-indicator__icon \{\s*color: var\(--cinder-status-warning-text\)/,
      );
    });

    test('out of date is an 8px hollow ring in the pending colour, never green', () => {
      const ring = block('.cinder-connection-indicator__ring');
      expect(ring).toContain('inline-size: 0.5rem');
      expect(ring).toContain('border: 0.09375rem solid var(--cinder-border-contrast)');
      expect(ring).toContain('background: transparent');
      expect(ring).not.toContain('success');
    });
  });
});
