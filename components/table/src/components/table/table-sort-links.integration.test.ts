/// <reference lib="dom" />
/**
 * COR-3467: with `sortLinks`, a sortable header and the stacked sort control are links, in the
 * server HTML and after hydration, so sorting works on a page that runs no script.
 */
import {
  hydrateServerHtml,
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const { default: Fixture } = await import('./table-sort-links.fixture.svelte');
const sourcePath = new URL('./table-sort-links.fixture.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const ascending = { column: 'name', direction: 'ascending' } as const;
const [linkedHtml, plainHtml, ascendingOnlyHtml] = await Promise.all([
  renderSvelteOnServer(sourcePath, { sort: ascending }),
  renderSvelteOnServer(sourcePath, { links: false }),
  renderSvelteOnServer(sourcePath, { sort: ascending, ascendingOnly: true }),
]);

function read(root: ParentNode) {
  const header = (name: string) => root.querySelector(`th[data-cinder-label="${name}"]`)!;
  const list = root.querySelector('.cinder-table__stack-sort ul');
  return { header, list, select: root.querySelector('.cinder-table__stack-sort select') };
}

function parsed(html: string) {
  const host = document.createElement('div');
  host.innerHTML = html;
  return read(host);
}

function expectLinks({ header, list, select }: ReturnType<typeof read>) {
  const link = header('Name').querySelector('a.cinder-table__sort-button');
  expect(link?.getAttribute('href')).toBe('?sort=-name');
  expect(link?.textContent?.trim()).toBe('Name');
  expect(header('Name').getAttribute('aria-sort')).toBe('ascending');
  // A sortable column with no link keeps its button.
  expect(header('State').querySelector('button.cinder-table__sort-button')).not.toBeNull();

  expect(select).toBeNull();
  const links = [...(list?.querySelectorAll('a') ?? [])];
  expect(links.map((item) => [item.textContent?.trim(), item.getAttribute('href')])).toEqual([
    ['Name, A to Z', '?sort=name'],
    ['Name, Z to A', '?sort=-name'],
  ]);
  expect(links.map((item) => item.getAttribute('aria-current'))).toEqual(['true', null]);
  const labelledBy = list?.getAttribute('aria-labelledby');
  expect(labelledBy).toBeTruthy();
  expect(list?.parentElement?.querySelector(`[id="${labelledBy}"]`)?.textContent?.trim()).toBe(
    'Sort by',
  );
}

describe('Table sortLinks', () => {
  test('serves the header link and the stacked list of links', () => {
    expectLinks(parsed(linkedHtml));
  });

  test('keeps the same links after hydration and leaves their clicks alone', async () => {
    const page = hydrateServerHtml(Fixture, linkedHtml, { sort: ascending });
    try {
      await tick();
      await tick();
      expectLinks(read(page.container));
      for (const link of page.container.querySelectorAll('a')) {
        const event = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      await tick();
      expect(read(page.container).header('Name').getAttribute('aria-sort')).toBe('ascending');
      expect(page.warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
    } finally {
      await page.cleanup();
    }
  });

  test('never sorts a linked column in place, even with no link for the next direction', () => {
    const { header } = parsed(ascendingOnlyHtml);
    expect(header('Name').querySelector('button, a')).toBeNull();
    expect(header('Name').textContent?.trim()).toBe('Name');
    expect(header('Name').getAttribute('aria-sort')).toBe('ascending');
  });

  test('without sortLinks keeps the buttons and the select', () => {
    const { header, list, select } = parsed(plainHtml);
    expect(header('Name').querySelector('button.cinder-table__sort-button')).not.toBeNull();
    expect(header('Name').querySelector('a')).toBeNull();
    expect(list).toBeNull();
    expect(select).not.toBeNull();
  });
});
