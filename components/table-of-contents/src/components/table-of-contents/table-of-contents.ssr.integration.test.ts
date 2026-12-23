import { describe, expect, test } from 'bun:test';

import { renderSvelteOnServer } from '@lostgradient/testing';

const source = new URL('./table-of-contents.svelte', import.meta.url).pathname;
const items = [{ id: 'a', label: 'A', level: 2, children: [{ id: 'b', label: 'B' }] }];

/** What the component rendered for these items before `collapsible` existed (COR-3478). */
const PLAIN =
  '<!--[--><!--[0--><nav class="cinder-table-of-contents" aria-label="On this page"><ul class="cinder-table-of-contents__list"><!--[--><li class="cinder-table-of-contents__item" data-level="2"><a class="cinder-table-of-contents__link" href="#a">A</a> <!--[0--><ul class="cinder-table-of-contents__list cinder-table-of-contents__list--nested"><!--[--><li class="cinder-table-of-contents__item"><a class="cinder-table-of-contents__link" href="#b">B</a> <!--[-1--><!--]--></li><!--]--></ul><!--]--></li><!--]--></ul><!----></nav><!--]--><!--]-->';

describe('TableOfContents server HTML', () => {
  test('without collapsible it is unchanged, byte for byte', async () => {
    expect(await renderSvelteOnServer(source, { items })).toBe(PLAIN);
  });

  test('collapsible puts the list in an open details inside the nav', async () => {
    const html = await renderSvelteOnServer(source, { items, collapsible: true });
    expect(html).toMatch(
      /<nav [^>]*aria-label="On this page"><details class="cinder-table-of-contents__disclosure" open=""><summary class="cinder-table-of-contents__summary">On this page<\/summary>/,
    );
    expect(html).toContain('href="#b"');
  });

  test('collapsible and closed renders the details without open', async () => {
    const html = await renderSvelteOnServer(source, {
      items,
      collapsible: true,
      open: false,
      ariaLabel: 'Contents',
    });
    expect(html).toContain('<details class="cinder-table-of-contents__disclosure">');
    expect(html).toContain('>Contents</summary>');
  });
});
