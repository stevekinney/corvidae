import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./load-more.css', import.meta.url)).text();

describe('LoadMore summary', () => {
  test('the count reads at the small body size, not the extra-small caption size', () => {
    expect(css).toMatch(
      /\.cinder-load-more__summary\s*\{[^}]*font-size:\s*var\(--cinder-text-sm\);/,
    );
  });
});
