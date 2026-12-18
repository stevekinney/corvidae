/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: QuotaMeter } = await import('./quota-meter.svelte');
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

describe('QuotaMeter', () => {
  test('standalone sidecar imports Meter styles', () => {
    const css = readFileSync(new URL('./quota-meter.css', import.meta.url), 'utf8');
    expect(css).toContain("@import '@lostgradient/meter/components/meter/meter.css';");
  });
  test('renders the cinder-quota-meter wrapper with its children', () => {
    const { container } = render(QuotaMeter, {
      used: 2,
      limit: 10,
      children: textSnippet('content'),
    });
    const element = container.querySelector('.cinder-quota-meter');
    expect(element).not.toBeNull();
    expect(element?.textContent).toContain('content');
    // The supporting text describes the meter it sits under.
    const describedBy = container.querySelector('[role="meter"]')?.getAttribute('aria-describedby');
    expect(container.querySelector(`[id="${describedBy}"]`)?.textContent?.trim()).toBe('content');
  });

  test('merges a custom class alongside cinder-quota-meter', () => {
    const { container } = render(QuotaMeter, {
      children: textSnippet('content'),
      used: 2,
      limit: 10,
      class: 'my-custom-class',
    });
    const element = container.querySelector('.cinder-quota-meter');
    expect(element?.getAttribute('class')).toContain('cinder-quota-meter');
    expect(element?.getAttribute('class')).toContain('my-custom-class');
  });

  test('composes quota-specific accessible value text', () => {
    const { container } = render(QuotaMeter, {
      used: 24,
      limit: 100,
      resetsAt: '2026-09-01T00:00:00Z',
      locale: 'en-US',
      timeZone: 'UTC',
    });
    const meter = container.querySelector('[role="meter"]');
    expect(meter?.getAttribute('aria-valuetext')).toContain('24 of 100 used');
    expect(meter?.getAttribute('aria-valuetext')).toContain('resets Sep 1, 2026');
  });

  test('uses the browser locale after mount when formatting a reset date', () => {
    const originalLanguage = navigator.language;
    Object.defineProperty(navigator, 'language', { configurable: true, value: 'de-DE' });
    try {
      const { container } = render(QuotaMeter, {
        used: 24,
        resetsAt: '2026-09-01T00:00:00Z',
        timeZone: 'UTC',
      });
      expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toContain(
        '01.09.2026',
      );
    } finally {
      Object.defineProperty(navigator, 'language', {
        configurable: true,
        value: originalLanguage,
      });
    }
  });

  test('announces unlimited quotas without inventing a finite limit', () => {
    const { container } = render(QuotaMeter, { used: 24, unlimited: true });
    // A group, not a live region: the amount is rendered, not streamed.
    expect(container.querySelector('[role="status"]')).toBeNull();
    const status = container.querySelector('[role="group"]');
    const name = (status?.getAttribute('aria-labelledby') ?? '')
      .split(' ')
      .map((id) => container.querySelector(`[id="${id}"]`)?.textContent)
      .join(' ');
    expect(name).toBe('Quota 24 used, unlimited');
    // The amount sits where a bounded meter's figure sits, on the label's line, with no empty track.
    expect(
      container.querySelector('.cinder-quota-meter__head .cinder-quota-meter__figure')?.textContent,
    ).toBe('24 used, unlimited');
    expect(container.querySelector('.cinder-meter')).toBeNull();
    expect(container.querySelector('[role="meter"]')).toBeNull();

    const hidden = render(QuotaMeter, { used: 24, unlimited: true, labelVisible: false });
    expect(hidden.container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Quota: 24 used, unlimited',
    );
  });

  test.each([0, -10])('uses Meter fallback wording for an invalid limit (%s)', (limit) => {
    const { container } = render(QuotaMeter, { used: 24, limit });
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toBe(
      '24 of 100 used',
    );
  });

  test('ignores an invalid reset date instead of throwing during render', () => {
    const { container } = render(QuotaMeter, { used: 24, resetsAt: 'not-a-date' });
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toBe(
      '24 of 100 used',
    );
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'normalizes a non-finite used value (%s) for Meter and accessible text',
    (used) => {
      const { container } = render(QuotaMeter, { used });
      const meter = container.querySelector('[role="meter"]');
      expect(meter?.getAttribute('aria-valuenow')).toBe('0');
      expect(meter?.getAttribute('aria-valuetext')).toBe('0 of 100 used');
    },
  );

  test('formats the Unix epoch when resetsAt is zero', () => {
    const { container } = render(QuotaMeter, {
      used: 24,
      resetsAt: 0,
      locale: 'en-US',
      timeZone: 'UTC',
    });
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toContain(
      'resets Jan 1, 1970',
    );
  });

  test('clamps finite negative usage for value, track, and accessible text', () => {
    const { container } = render(QuotaMeter, { used: -24, limit: 100 });
    const meter = container.querySelector('[role="meter"]');
    const fill = container.querySelector('.cinder-meter__fill');

    expect(meter?.getAttribute('aria-valuenow')).toBe('0');
    expect(meter?.getAttribute('aria-valuetext')).toBe('0 of 100 used');
    expect(fill?.getAttribute('style')).toContain('--_cinder-meter-progress: 0');
  });

  test('shows the label and a locale-formatted figure, naming the meter by the visible label', () => {
    const { container } = render(QuotaMeter, {
      used: 7940,
      limit: 10_000,
      label: 'Emails sorted',
      locale: 'en-US',
    });
    const label = container.querySelector('.cinder-quota-meter__label');
    const meter = container.querySelector('[role="meter"]');
    expect(label?.textContent).toBe('Emails sorted');
    expect(container.querySelector('.cinder-quota-meter__figure')?.textContent).toBe(
      '7,940 of 10,000',
    );
    expect(meter?.getAttribute('aria-labelledby')).toBe(label?.getAttribute('id') ?? 'missing');
    expect(meter?.getAttribute('aria-valuetext')).toBe('7,940 of 10,000 used');
  });

  test('keeps the label as the accessible name only when labelVisible is false', () => {
    const { container } = render(QuotaMeter, { used: 3, label: 'Seats', labelVisible: false });
    expect(container.querySelector('.cinder-quota-meter__head')).toBeNull();
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-label')).toBe('Seats');
  });

  test('reads a soft limit as a guide and says how far past it usage is, without clamping silently', () => {
    const { container } = render(QuotaMeter, {
      used: 12_400,
      limit: 10_000,
      limitKind: 'soft',
      locale: 'en-US',
    });
    const root = container.querySelector('.cinder-quota-meter');
    const meter = container.querySelector('[role="meter"]');
    expect(root?.getAttribute('data-cinder-quota-state')).toBe('over');
    expect(root?.getAttribute('data-cinder-limit-kind')).toBe('soft');
    expect(container.querySelector('.cinder-quota-meter__figure')?.textContent).toBe(
      '12,400 of about 10,000',
    );
    expect(meter?.getAttribute('aria-valuenow')).toBe('10000');
    expect(meter?.getAttribute('aria-valuetext')).toBe('12,400 of about 10,000 used, 2,400 over');
  });

  test('marks a reached hard limit as over and a quota under its limit as under', () => {
    const over = render(QuotaMeter, { used: 100, limit: 100 }).container;
    expect(over.querySelector('.cinder-quota-meter')?.getAttribute('data-cinder-quota-state')).toBe(
      'over',
    );
    expect(over.querySelector('.cinder-quota-meter')?.getAttribute('data-cinder-limit-kind')).toBe(
      'hard',
    );
    const under = render(QuotaMeter, { used: 40, limit: 100 }).container;
    expect(
      under.querySelector('.cinder-quota-meter')?.getAttribute('data-cinder-quota-state'),
    ).toBe('under');
  });

  test('the last tenth of a limit is near: warning tone, and the summary says so', () => {
    const { container } = render(QuotaMeter, { used: 92, limit: 100 });
    expect(
      container.querySelector('.cinder-quota-meter')?.getAttribute('data-cinder-quota-state'),
    ).toBe('near');
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuetext')).toBe(
      '92 of 100 used, nearly full',
    );
    const css = readFileSync(new URL('./quota-meter.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\[data-cinder-quota-state='near'\]\s*\.cinder-meter__fill\s*\{\s*background: var\(--cinder-status-warning-indicator\)/,
    );
    expect(
      render(QuotaMeter, { used: 89, limit: 100 })
        .container.querySelector('.cinder-quota-meter')
        ?.getAttribute('data-cinder-quota-state'),
    ).toBe('under');
  });

  test('never stretches past a readable width on its own', () => {
    const css = readFileSync(new URL('./quota-meter.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cinder-quota-meter\s*\{[^}]*max-inline-size: 28rem/s);
  });

  test('colours a passed soft guide as a warning and a reached hard limit as danger', () => {
    const css = readFileSync(new URL('./quota-meter.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\[data-cinder-limit-kind='soft'\]\s*\.cinder-meter__fill\s*\{\s*background: var\(--cinder-status-warning-indicator\)/,
    );
    expect(css).toMatch(
      /\[data-cinder-limit-kind='hard'\]\s*\.cinder-meter__fill\s*\{\s*background: var\(--cinder-status-danger-solid\)/,
    );
  });
});
