import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./carousel.css', import.meta.url)).text();

/** The body of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.[\]()'=]/g, '\\$&');
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
}

describe('Carousel CSS', () => {
  test('a slide image is capped in height so a wide container cannot push the words out of sight', () => {
    expect(rule('.cinder-carousel__image')).toMatch(/max-block-size:\s*24rem;/);
  });

  test('an inactive dot is painted from the control border tier, not a faint mix of the text colour', () => {
    const dot = rule('.cinder-carousel__dot');
    expect(dot).toMatch(/background:\s*var\(--cinder-border-control\);/);
    expect(dot).not.toContain('color-mix');
  });
});
