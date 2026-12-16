import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./pagination.css', import.meta.url)).text();

describe('Pagination ellipsis', () => {
  test('takes the footprint of a page button, so the gaps around it match the gaps between pages', () => {
    const rule = css.match(/\.cinder-pagination__ellipsis\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/min-inline-size:\s*2\.25rem;/);
    expect(rule).toMatch(/min-block-size:\s*2\.25rem;/);
  });
});
