import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./stacked-list-item.css', import.meta.url)).text();

describe('StackedListItem beside a ListDetail handle', () => {
  test('keeps its text clear of the handle that floats over the list, by the inset the list names', () => {
    // ListDetail draws its Hide handle over the rows at the divider and names how far a row's text
    // keeps from its end (`--_cinder-list-detail-handle-inset`); the row pads its layout by it, so the
    // time at the end of a row never sits under the handle. Outside a ListDetail the name is unset
    // and the row is as it was.
    const rule =
      css.match(
        /\.cinder-stacked-list-item > \.cinder-stacked-list-item__layout \{([^}]*)\}/,
      )?.[1] ?? '';
    expect(rule.replace(/\s+/g, ' ')).toContain(
      'padding-inline-end: var(--_cinder-list-detail-handle-inset, 0px);',
    );
  });
});
