import { describe, expect, test } from 'bun:test';

const stylesheet = await Bun.file(new URL('./description-list.css', import.meta.url)).text();

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(selector: string): string {
  const start = stylesheet.indexOf(`  ${selector} {`);
  expect(start, `${selector} has a rule`).toBeGreaterThan(-1);
  return stylesheet.slice(start, stylesheet.indexOf('}', start));
}

describe('description list fills and contains its content', () => {
  test('the root fills the width it is given, so a striped list is never shrink-to-fit', () => {
    expect(declarations('.cinder-description-list')).toContain('inline-size: 100%');
  });

  test('an identifier group shrinks with its row and its value breaks anywhere', () => {
    expect(declarations('.cinder-description-list__identifier-group')).toContain(
      'min-inline-size: 0',
    );
    const value = declarations('.cinder-description-list__identifier');
    expect(value).toContain('min-inline-size: 0');
    expect(value).toContain('overflow-wrap: anywhere');
  });

  test('the inline copy glyph is full size and set apart from the identifier', () => {
    const copy = declarations(
      '.cinder-description-list__identifier-group .cinder-copy-button[data-cinder-icon-only]',
    );
    expect(copy).toContain('font-size: var(--cinder-text-lg)');
    expect(copy).toContain('margin-inline-start: var(--cinder-space-1-5)');
  });
});
