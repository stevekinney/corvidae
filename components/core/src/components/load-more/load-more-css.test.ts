import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./load-more.css', import.meta.url)).text();

describe('LoadMore summary', () => {
  test('the count reads at the small body size, not the extra-small caption size', () => {
    expect(css).toMatch(
      /\.cinder-load-more__summary\s*\{[^}]*font-size:\s*var\(--cinder-text-sm\);/,
    );
  });
});

describe('LoadMore failure line', () => {
  test('takes the warning tone in the default variant too, not only in the footer', () => {
    expect(css).toMatch(
      /\n {2}\.cinder-load-more__summary\[data-cinder-error\]\s*\{[^}]*color:\s*var\(--cinder-status-warning-text\);/,
    );
  });
});
