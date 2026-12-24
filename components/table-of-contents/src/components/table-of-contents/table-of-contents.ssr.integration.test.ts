import { describe, expect, test } from 'bun:test';

import { renderSvelteOnServer } from '@lostgradient/testing';

const source = new URL('./table-of-contents.svelte', import.meta.url).pathname;
const items = [{ id: 'a', label: 'A', level: 2, children: [{ id: 'b', label: 'B' }] }];

/** What the component rendered for these items before `collapsible` existed (COR-3478). */
const PLAIN =
  '<!--[--><!--[0--><nav class="cinder-table-of-contents" aria-label="On this page"><ul class="cinder-table-of-contents__list"><!--[--><li class="cinder-table-of-contents__item" data-level="2"><a class="cinder-table-of-contents__link" href="#a">A</a> <!--[0--><ul class="cinder-table-of-contents__list cinder-table-of-contents__list--nested"><!--[--><li class="cinder-table-of-contents__item"><a class="cinder-table-of-contents__link" href="#b">B</a> <!--[-1--><!--]--></li><!--]--></ul><!--]--></li><!--]--></ul><!----></nav><!--]--><!--]-->';

// Each render starts a compiler process, so it happens once here, outside any test's deadline.
const plain = await renderSvelteOnServer(source, { items });
const open = await renderSvelteOnServer(source, { items, collapsible: true });
const closed = await renderSvelteOnServer(source, {
  items,
  collapsible: true,
  open: false,
  ariaLabel: 'Contents',
});

describe('TableOfContents server HTML', () => {
  test('without collapsible it is unchanged, byte for byte', () => {
    expect(plain).toBe(PLAIN);
  });

  test('collapsible puts the list in an open details inside the nav', () => {
    expect(open).toMatch(
      /<nav [^>]*aria-label="On this page"><details class="cinder-table-of-contents__disclosure" open=""><summary class="cinder-table-of-contents__summary">On this page<\/summary>/,
    );
    expect(open).toContain('href="#b"');
  });

  test('collapsible and closed renders the details without open', () => {
    expect(closed).toContain('<details class="cinder-table-of-contents__disclosure">');
    expect(closed).toContain('>Contents</summary>');
  });
});
