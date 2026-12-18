import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./pagination.css', import.meta.url)).text();

describe('Pagination ellipsis', () => {
  test('takes the footprint of a page button, so the gaps around it match the gaps between pages', () => {
    const rule = css.match(/\.cinder-pagination__ellipsis\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/min-inline-size:\s*2\.25rem;/);
    expect(rule).toMatch(/min-block-size:\s*2\.25rem;/);
  });
});

describe('Pagination ellipsis legibility', () => {
  test('is drawn a step larger than the page numbers, at the medium weight', () => {
    const rule = css.match(/\.cinder-pagination__ellipsis\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/font-size:\s*var\(--cinder-text-base\);/);
    expect(rule).toMatch(/font-weight:\s*var\(--cinder-font-medium\);/);
  });
});
