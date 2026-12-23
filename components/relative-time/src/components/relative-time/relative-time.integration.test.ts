/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  hydrateServerHtml,
  prepareSvelteServerSources,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: RelativeTime } = await import('./relative-time.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
// A top-level static import of 'svelte' resolves to svelte/index-server.js in Bun's
// non-browser environment, making `mount()` throw "not available on the server".
const { createRawSnippet, flushSync } = await import('svelte');
const relativeTimeSource = new URL('./relative-time.svelte', import.meta.url).pathname;
const localeSource = new URL('./relative-time-locale.fixture.svelte', import.meta.url).pathname;
const mixedSource = new URL('./relative-time-mixed.fixture.svelte', import.meta.url).pathname;
const afternoon = '2026-12-22T15:00:00Z';
/** Zones and locales `Intl` rejects. */
const rejected = [{ timeZone: 'Mars/Base' }, { timeZone: '' }, { locale: 'de_DE' }];
await prepareSvelteServerSources([relativeTimeSource, localeSource, mixedSource]);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const rejectedHtml = await Promise.all(
  rejected.map((props) => renderSvelteOnServer(relativeTimeSource, { date: afternoon, ...props })),
);
const mixedHtml = await renderSvelteOnServer(mixedSource, {});
const [
  relativeTimeServerHtml,
  plainDateHtml,
  germanDateHtml,
  germanContextHtml,
  denverDateHtml,
  invalidDateHtml,
] = await Promise.all([
  renderSvelteOnServer(relativeTimeSource, {
    date: Date.UTC(2026, 0, 1, 12),
    locale: 'en',
    tick: false,
  }),
  renderSvelteOnServer(relativeTimeSource, { date: afternoon }),
  renderSvelteOnServer(relativeTimeSource, { date: afternoon, locale: 'de-DE' }),
  renderSvelteOnServer(localeSource, { date: afternoon, locale: 'de-DE' }),
  renderSvelteOnServer(relativeTimeSource, {
    date: '2026-12-22T02:00:00Z',
    timeZone: 'America/Denver',
  }),
  renderSvelteOnServer(relativeTimeSource, { date: 'not-a-date' }),
]);

afterEach(cleanup);

/** The `time` element in server HTML. */
function timeElement(html: string): HTMLTimeElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.querySelector('time')!;
}

/** Creates a Svelte 5 Snippet that renders text content. */
function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

describe('RelativeTime', () => {
  test('renders the cinder-relative-time wrapper with its children', () => {
    const { container } = render(RelativeTime, { children: textSnippet('content') });
    const element = container.querySelector('.cinder-relative-time');
    expect(element).not.toBeNull();
    expect(element?.textContent).toContain('content');
  });

  test('merges a custom class alongside cinder-relative-time', () => {
    const { container } = render(RelativeTime, {
      children: textSnippet('content'),
      class: 'my-custom-class',
    });
    const element = container.querySelector('.cinder-relative-time');
    expect(element?.getAttribute('class')).toContain('cinder-relative-time');
    expect(element?.getAttribute('class')).toContain('my-custom-class');
  });

  test('counts the first minute in seconds with `seconds`, and says "just now" without it', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 0, 2, 18);
    try {
      const counted = render(RelativeTime, {
        date: Date.UTC(2026, 0, 2, 18) - 9_000,
        locale: 'en',
        seconds: true,
        tick: false,
      });
      expect(counted.container.querySelector('time')?.textContent).toBe('9 s ago');
      cleanup();
      const plain = render(RelativeTime, {
        date: Date.UTC(2026, 0, 2, 18) - 9_000,
        locale: 'en',
        tick: false,
      });
      expect(plain.container.querySelector('time')?.textContent).toBe('just now');
    } finally {
      Date.now = realNow;
    }
  });

  test('reads past and future deltas on the shared design format', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 0, 2, 18);
    try {
      const past = render(RelativeTime, {
        date: Date.UTC(2026, 0, 2, 17),
        locale: 'en',
        timeZone: 'America/Chicago',
        tick: false,
      });
      expect(past.container.querySelector('time')?.textContent).toBe('1 h ago');
      past.unmount();
      const minutes = render(RelativeTime, {
        date: Date.UTC(2026, 0, 2, 17, 56),
        locale: 'en',
        timeZone: 'America/Chicago',
        tick: false,
      });
      expect(minutes.container.querySelector('time')?.textContent).toBe('4 min ago');
      minutes.unmount();
      const future = render(RelativeTime, {
        date: Date.UTC(2026, 0, 2, 20),
        locale: 'en',
        timeZone: 'America/Chicago',
        tick: false,
      });
      expect(future.container.querySelector('time')?.textContent).toBe('in 2 h');
    } finally {
      Date.now = realNow;
    }
  });

  test('reads yesterday as a clock time in the given zone', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 10, 2, 16, 46);
    try {
      const view = render(RelativeTime, {
        date: Date.UTC(2026, 10, 1, 22, 12),
        timeZone: 'America/Chicago',
        locale: 'en-US',
        tick: false,
      });
      expect(view.container.querySelector('time')?.textContent).toBe('Yesterday, 4:12\u00a0PM');
    } finally {
      Date.now = realNow;
    }
  });

  test('inSentence writes a leading day word in lower case and leaves other labels alone', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 10, 2, 16, 46);
    try {
      const props = {
        date: Date.UTC(2026, 10, 1, 22, 12),
        timeZone: 'America/Chicago',
        locale: 'en-US',
        tick: false,
      };
      const inline = render(RelativeTime, { ...props, inSentence: true });
      expect(inline.container.querySelector('time')?.textContent).toBe('yesterday, 4:12 PM');
      cleanup();
      const standalone = render(RelativeTime, props);
      expect(standalone.container.querySelector('time')?.textContent).toBe('Yesterday, 4:12 PM');
      cleanup();
      const minutes = render(RelativeTime, {
        ...props,
        date: Date.now() - 4 * 60_000,
        inSentence: true,
      });
      expect(minutes.container.querySelector('time')?.textContent).toBe('4 min ago');
    } finally {
      Date.now = realNow;
    }
  });

  test('absolute format never reads relative and puts the relative reading in the tooltip', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 10, 2, 16, 46);
    try {
      const view = render(RelativeTime, {
        date: Date.UTC(2026, 10, 2, 16, 44),
        format: 'absolute',
        timeZone: 'America/Chicago',
        locale: 'en-US',
        tick: false,
      });
      const element = view.container.querySelector('time');
      expect(element?.textContent).toBe('Today, 10:44\u00a0AM');
      expect(element?.getAttribute('title')).toBe('2 min ago');
    } finally {
      Date.now = realNow;
    }
  });

  test('absolute format says Today but names yesterday by its day (row 80h)', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 10, 2, 16, 46);
    try {
      const read = (date: number, dayWords?: boolean | 'today') =>
        render(RelativeTime, {
          date,
          format: 'absolute',
          ...(dayWords === undefined ? {} : { dayWords }),
          timeZone: 'America/Chicago',
          locale: 'en-US',
          tick: false,
        }).container.querySelector('time')?.textContent;
      expect(read(Date.UTC(2026, 10, 2, 16, 44))).toBe('Today, 10:44\u00a0AM');
      expect(read(Date.UTC(2026, 10, 1, 22, 12))).toBe('Sun Nov 1, 4:12\u00a0PM');
      expect(read(Date.UTC(2026, 10, 1, 22, 12), true)).toBe('Yesterday, 4:12\u00a0PM');
      expect(read(Date.UTC(2026, 10, 2, 16, 44), false)).toBe('Mon Nov 2, 10:44\u00a0AM');
    } finally {
      Date.now = realNow;
    }
  });

  test('relative format carries the full dated reading in the tooltip', () => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 10, 2, 16, 46);
    try {
      const view = render(RelativeTime, {
        date: Date.UTC(2026, 10, 1, 22, 12),
        timeZone: 'America/Chicago',
        locale: 'en-US',
        tick: false,
      });
      expect(view.container.querySelector('time')?.getAttribute('title')).toMatch(
        /^Sunday, November 1, 2026.*4:12.PM CST$/,
      );
    } finally {
      Date.now = realNow;
    }
  });

  test('an explicit title replaces the tooltip', () => {
    const { container } = render(RelativeTime, { date: Date.now(), title: 'Sent', tick: false });
    expect(container.querySelector('time')?.getAttribute('title')).toBe('Sent');
  });

  test('defers the clock-derived label until after mounting', () => {
    const source = readFileSync(new URL('./relative-time.svelte', import.meta.url), 'utf8');

    expect(source).toContain('const initialNow = Date.now();');
    expect(source).toContain('let now = $state(initialNow);');
    expect(source).toContain('hasMounted = true;');
    expect(source).toContain('{hasMounted ? label : serverText}');
  });

  test('server-renders the calendar date, in the locale and time zone it was given', () => {
    expect(timeElement(plainDateHtml).textContent).toBe('December 22, 2026');
    expect(timeElement(germanDateHtml).textContent).toBe('22. Dezember 2026');
    expect(timeElement(germanContextHtml).textContent).toBe('22. Dezember 2026');
    expect(timeElement(denverDateHtml).textContent).toBe('December 21, 2026');
  });

  // The HTML the component served before it wrote a date, for a zone or locale it cannot format.
  test.each(rejected.map((props, index) => [JSON.stringify(props), index] as const))(
    'serves an empty time element for %s',
    (_, index) => {
      expect(rejectedHtml[index]).toBe(
        '<!--[--><time class="cinder-relative-time" datetime="2026-12-22T15:00:00.000Z"><!--[-1--><!--]--></time><!--]-->',
      );
    },
  );

  test('a page with one rejected zone still serves its other date', () => {
    const host = document.createElement('div');
    host.innerHTML = mixedHtml;
    expect([...host.querySelectorAll('time')].map((time) => time.textContent)).toEqual([
      '',
      'December 22, 2026',
    ]);
  });

  // COR-3465: both strings were printed by the component as it was before the server date.
  test('serves and hydrates an invalid date with the same HTML as before', async () => {
    expect(invalidDateHtml).toBe(
      '<!--[--><time class="cinder-relative-time"><!--[-1--><!--]--></time><!--]-->',
    );
    const view = hydrateServerHtml(RelativeTime, invalidDateHtml, {
      date: 'not-a-date',
      tick: false,
    });
    flushSync();
    expect(view.container.innerHTML).toBe(
      '<!--[--><time class="cinder-relative-time">Invalid date<!--[-1--><!--]--></time><!--]-->',
    );
    await view.cleanup();
  });

  test.each([
    [afternoon, () => plainDateHtml, '2 h ago'],
    ['not-a-date', () => invalidDateHtml, 'Invalid date'],
  ])('hydrates %s without a warning and then reads as before', async (date, html, label) => {
    const realNow = Date.now;
    Date.now = () => Date.UTC(2026, 11, 22, 17);
    const errors = spyOn(console, 'error');
    const warnings = spyOn(console, 'warn');
    try {
      const view = hydrateServerHtml(RelativeTime, html(), { date, tick: false });
      expect(view.warnings).toEqual([]);
      // Svelte patches differing text without a warning, so the first client render is read too.
      expect(view.container.querySelector('time')?.textContent).toBe(
        timeElement(html()).textContent,
      );
      flushSync();
      expect(view.container.querySelector('time')?.textContent).toBe(label);
      expect(warnings).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
      await view.cleanup();
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
      Date.now = realNow;
    }
  });

  test('server-renders a stable semantic time before the relative label mounts', () => {
    const html = relativeTimeServerHtml;
    expect(html).toContain('datetime="2026-01-01T12:00:00.000Z"');
    expect(html).not.toContain('Yesterday');
    expect(html).not.toContain('just now');
    expect(html).not.toContain('title=');
  });

  test.each([new Date('invalid'), 'not-a-date'])('renders invalid dates safely: %s', (date) => {
    const { container } = render(RelativeTime, { date, tick: false });
    const element = container.querySelector('time');
    expect(element?.textContent).toBe('Invalid date');
    expect(element?.hasAttribute('datetime')).toBe(false);
  });

  test('shares an adaptive clock across mounted instances', () => {
    const originalSetTimeout = window.setTimeout;
    const originalClearTimeout = window.clearTimeout;
    let scheduleCount = 0;
    const scheduledDelays: number[] = [];
    let clearCount = 0;
    window.setTimeout = ((callback: TimerHandler, delay?: number) => {
      scheduleCount += 1;
      scheduledDelays.push(delay ?? 0);
      return originalSetTimeout(callback, delay);
    }) as typeof window.setTimeout;
    window.clearTimeout = ((timer?: number) => {
      clearCount += 1;
      return originalClearTimeout(timer);
    }) as typeof window.clearTimeout;

    try {
      const oldDate = Date.now() - 2 * 60 * 60 * 1_000;
      const first = render(RelativeTime, { date: oldDate });
      const second = render(RelativeTime, { date: oldDate });
      expect(scheduleCount).toBe(2);
      expect(scheduledDelays.at(-1)).toBeGreaterThan(299_000);
      expect(scheduledDelays.at(-1)).toBeLessThanOrEqual(300_000);
      first.unmount();
      expect(clearCount).toBe(2);
      second.unmount();
      expect(clearCount).toBe(3);
    } finally {
      window.setTimeout = originalSetTimeout;
      window.clearTimeout = originalClearTimeout;
    }
  });

  test('resubscribes when a bound timestamp changes its cadence', async () => {
    const originalSetTimeout = window.setTimeout;
    const originalClearTimeout = window.clearTimeout;
    const scheduledDelays: number[] = [];
    window.setTimeout = ((callback: TimerHandler, delay?: number) => {
      scheduledDelays.push(delay ?? 0);
      return originalSetTimeout(callback, delay);
    }) as typeof window.setTimeout;
    window.clearTimeout = ((timer?: number) =>
      originalClearTimeout(timer)) as typeof window.clearTimeout;

    try {
      const view = render(RelativeTime, { date: Date.now() - 2 * 60 * 60 * 1_000 });
      await view.rerender({ date: Date.now() });
      expect(scheduledDelays.at(-1)).toBeLessThanOrEqual(60_001);
      view.unmount();
    } finally {
      window.setTimeout = originalSetTimeout;
      window.clearTimeout = originalClearTimeout;
    }
  });

  test('schedules at the next whole minute of the displayed age', () => {
    const originalSetTimeout = window.setTimeout;
    const originalClearTimeout = window.clearTimeout;
    const scheduledDelays: number[] = [];
    window.setTimeout = ((callback: TimerHandler, delay?: number) => {
      scheduledDelays.push(delay ?? 0);
      return originalSetTimeout(callback, delay);
    }) as typeof window.setTimeout;
    window.clearTimeout = ((timer?: number) =>
      originalClearTimeout(timer)) as typeof window.clearTimeout;

    try {
      const renderedAt = Date.now();
      // 90 seconds old: the label turns from "1 min ago" to "2 min ago" 30 seconds from now.
      const view = render(RelativeTime, { date: renderedAt - 90_000 });
      const elapsed = Date.now() - renderedAt;
      expect(scheduledDelays.at(-1)).toBeGreaterThan(30_000 - elapsed - 5);
      expect(scheduledDelays.at(-1)).toBeLessThanOrEqual(30_001);
      view.unmount();
    } finally {
      window.setTimeout = originalSetTimeout;
      window.clearTimeout = originalClearTimeout;
    }
  });
});
