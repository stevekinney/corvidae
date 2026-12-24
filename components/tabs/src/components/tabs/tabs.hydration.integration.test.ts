/// <reference lib="dom" />
/**
 * Server HTML, hydration and the `links` bar of Tabs (COR-3464): every panel is served, the tabs are
 * links a page without script can follow, and hydrating keeps the panel a person revealed.
 */
import { describe, expect, spyOn, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
  waitUntil,
} from '@lostgradient/testing';

setupHappyDom();

const { default: Harness } = await import('./tabs-hydration-harness.svelte');
const sourcePath = new URL('./tabs-hydration-harness.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
// A fragment percent-encodes the first two; the third holds what looks like an escape already.
const encodedValues = ['履歴', 'past orders', 'a%20b'] as const;
const encodedHtml = await Promise.all(
  encodedValues.map((second) => renderSvelteOnServer(sourcePath, { second })),
);
const [tabHtml, lazyHtml, linkHtml, linksWithoutHrefHtml, hrefsWithoutLinksHtml] =
  await Promise.all([
    renderSvelteOnServer(sourcePath, {}),
    renderSvelteOnServer(sourcePath, { lazy: true }),
    renderSvelteOnServer(sourcePath, { links: true }),
    renderSvelteOnServer(sourcePath, { links: true, hrefs: false }),
    renderSvelteOnServer(sourcePath, { hrefs: true }),
  ]);

function parse(html: string) {
  const host = document.createElement('div');
  host.innerHTML = html;
  const tab = (name: string) => {
    const found = host.querySelector(`[data-cinder-value="${name}"].cinder-tab`);
    if (!found) throw new Error(`no tab ${name}`);
    return found;
  };
  const panel = (name: string) =>
    host.querySelector(`.cinder-tab-panel[data-cinder-value="${name}"]`);
  return { host, tab, panel };
}

async function hydrated(html: string, props: Record<string, unknown> = {}) {
  const result = hydrateServerHtml(Harness, html, props);
  await tick();
  await tick();
  const read = (testId: string) =>
    result.container.querySelector(`[data-testid="${testId}"]`)?.textContent;
  const element = <T extends Element = HTMLElement>(selector: string) => {
    const found = result.container.querySelector<T>(selector);
    if (!found) throw new Error(`no ${selector}`);
    return found;
  };
  const tab = (name: string) => element(`.cinder-tab[data-cinder-value="${name}"]`);
  const panel = (name: string) => element(`.cinder-tab-panel[data-cinder-value="${name}"]`);
  return { ...result, read, element, tab, panel };
}

/** The server HTML as the browser leaves it once a person has followed a link into panel two. */
const revealed = (html: string, name: string) => {
  const { host, panel } = parse(html);
  panel(name)!.removeAttribute('hidden');
  return host.innerHTML;
};
const revealedSecond = (html: string) => revealed(html, 'two');

function click(target: Element, modifiers: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(event);
  return event;
}

describe('Tabs server HTML', () => {
  test('holds every panel, the inactive ones hidden until found', () => {
    const { panel } = parse(tabHtml);
    expect(panel('one')?.textContent?.trim()).toBe('first body');
    expect(panel('one')?.hasAttribute('hidden')).toBe(false);
    for (const name of ['two', 'three']) {
      expect(panel(name)?.getAttribute('hidden')).toBe('until-found');
    }
    expect(panel('two')?.textContent?.trim()).toBe('second body');
  });

  test('serves each tab as a link to its panel', () => {
    const { tab, panel } = parse(tabHtml);
    expect(tab('one').tagName).toBe('A');
    expect(tab('two').getAttribute('href')).toBe(`#${panel('two')!.id}`);
    // Every enabled link is reachable with Tab; only the selected one says so explicitly.
    expect(tab('one').getAttribute('tabindex')).toBe('0');
    expect(tab('two').hasAttribute('tabindex')).toBe(false);
    expect(panel('two')!.hasAttribute('tabindex')).toBe(false);
    expect(tab('three').hasAttribute('href')).toBe(false);
    expect(tab('three').getAttribute('aria-disabled')).toBe('true');
  });

  test('mounts only the active panel when its panels are lazy', () => {
    const { panel } = parse(lazyHtml);
    expect(panel('one')).not.toBeNull();
    expect(panel('two')).toBeNull();
  });

  test('serves a links bar as a list of the caller’s links, with no tab roles', () => {
    const { host, tab } = parse(linkHtml);
    expect(host.querySelector('[role="tablist"], [role="tab"], [role="tabpanel"]')).toBeNull();
    expect(host.querySelectorAll('.cinder-tab-list li')).toHaveLength(3);
    expect(tab('two').getAttribute('href')).toBe('/two');
    expect(tab('one').getAttribute('aria-current')).toBe('page');
    expect(tab('two').hasAttribute('aria-current')).toBe(false);
    expect(tab('two').hasAttribute('tabindex')).toBe(false);
  });
});

describe('Tabs hydration', () => {
  test('an untouched page keeps its panel, without warnings or callbacks', async () => {
    const page = await hydrated(tabHtml);
    try {
      expect(page.read('value-readout')).toBe('one');
      expect(page.read('change-readout')).toBe('');
      expect(page.panel('two').getAttribute('hidden')).toBe('until-found');
      expect(page.tab('one').getAttribute('tabindex')).toBe('0');
      expect(page.tab('two').getAttribute('tabindex')).toBe('-1');
      expect(page.warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
    } finally {
      await page.cleanup();
    }
  });

  test('makes the tab of a panel a person revealed active and tells the caller', async () => {
    const page = await hydrated(revealedSecond(tabHtml));
    try {
      expect(page.read('value-readout')).toBe('two');
      expect(page.read('change-readout')).toBe('two');
      expect(page.panel('two').hasAttribute('hidden')).toBe(false);
      expect(page.panel('one').getAttribute('hidden')).toBe('until-found');
    } finally {
      await page.cleanup();
    }
  });

  for (const [index, second] of encodedValues.entries()) {
    test(`keeps the panel whose link a person followed, when its value is "${second}"`, async () => {
      const served = revealed(encodedHtml[index]!, second);
      const id = parse(served).panel(second)!.id;
      // The served link holds the id as written; the address encodes it, and keeps an escape.
      const link = parse(served).tab(second).getAttribute('href')!;
      expect(link).toBe(`#${id}`);
      window.location.hash = link;
      const page = await hydrated(served, { second });
      try {
        expect(page.read('value-readout')).toBe(second);
        expect(page.panel(second).hasAttribute('hidden')).toBe(false);
      } finally {
        window.location.hash = '';
        await page.cleanup();
      }
    });
  }

  test('reads a malformed fragment as naming no panel', async () => {
    const served = revealedSecond(tabHtml);
    window.location.hash = `#${parse(served).panel('two')!.id.replace(/two$/, '%E5%')}`;
    const page = await hydrated(served);
    try {
      expect(page.read('value-readout')).toBe('two');
    } finally {
      window.location.hash = '';
      await page.cleanup();
    }
  });

  test('passes over a revealed panel when the address names another', async () => {
    const served = revealedSecond(tabHtml);
    window.location.hash = `#${parse(served).panel('one')!.id}`;
    const page = await hydrated(served);
    try {
      expect(page.read('value-readout')).toBe('one');
      expect(page.panel('two').getAttribute('hidden')).toBe('until-found');
    } finally {
      window.location.hash = '';
      await page.cleanup();
    }
  });

  test('hides a revealed panel again when the caller refuses the change', async () => {
    const page = await hydrated(revealedSecond(tabHtml), { refuse: true });
    try {
      expect(page.read('value-readout')).toBe('one');
      expect(page.panel('two').getAttribute('hidden')).toBe('until-found');
    } finally {
      await page.cleanup();
    }
  });

  test('makes a tab active when the browser finds text in its panel', async () => {
    const page = await hydrated(tabHtml);
    try {
      const panel = page.panel('two');
      panel.dispatchEvent(new Event('beforematch', { bubbles: true }));
      panel.removeAttribute('hidden');
      await tick();
      expect(page.read('value-readout')).toBe('two');
      expect(page.panel('one').getAttribute('hidden')).toBe('until-found');
      expect(panel.hasAttribute('hidden')).toBe(false);
    } finally {
      await page.cleanup();
    }
  });

  test('hides a found panel again when the caller refuses the change', async () => {
    const page = await hydrated(tabHtml, { refuse: true });
    try {
      const panel = page.panel('two');
      panel.dispatchEvent(new Event('beforematch', { bubbles: true }));
      panel.removeAttribute('hidden');
      await waitUntil(() => panel.getAttribute('hidden') === 'until-found');
      expect(page.read('value-readout')).toBe('one');
    } finally {
      await page.cleanup();
    }
  });

  test('switches panels on a plain click without following the link', async () => {
    const page = await hydrated(tabHtml);
    try {
      expect(click(page.tab('two')).defaultPrevented).toBe(true);
      await tick();
      expect(page.read('value-readout')).toBe('two');
      expect(page.panel('two').hasAttribute('hidden')).toBe(false);
    } finally {
      await page.cleanup();
    }
  });

  test('leaves a modified click to the browser', async () => {
    const page = await hydrated(tabHtml);
    try {
      for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
        expect(click(page.tab('two'), modifiers).defaultPrevented).toBe(false);
      }
      await tick();
      expect(page.read('value-readout')).toBe('one');
    } finally {
      await page.cleanup();
    }
  });

  test('refuses a disabled tab', async () => {
    const page = await hydrated(tabHtml);
    try {
      click(page.tab('three'));
      await tick();
      expect(page.read('value-readout')).toBe('one');
    } finally {
      await page.cleanup();
    }
  });

  test('leaves a links bar’s clicks and focus order to the browser', async () => {
    const page = await hydrated(linkHtml, { links: true });
    try {
      expect(click(page.tab('two')).defaultPrevented).toBe(false);
      await tick();
      expect(page.tab('two').hasAttribute('tabindex')).toBe(false);
      expect(page.warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
    } finally {
      await page.cleanup();
    }
  });

  test('warns when a tab’s href and the links prop disagree', async () => {
    for (const [html, props] of [
      [linksWithoutHrefHtml, { links: true, hrefs: false }],
      [hrefsWithoutLinksHtml, { hrefs: true }],
    ] as const) {
      // The warning comes from an effect, after hydration has stopped collecting its own.
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      const page = await hydrated(html, props);
      try {
        expect(warn.mock.calls.join('\n')).toContain('[cinder Tab]');
        expect(warn.mock.calls.join('\n')).toContain('links');
      } finally {
        warn.mockRestore();
        await page.cleanup();
      }
    }
  });
});
