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

  test('the inline copy button keeps a 24px box the inline appearance would drop', () => {
    const copy = declarations(
      '.cinder-description-list__identifier-group .cinder-copy-button[data-cinder-icon-only]',
    );
    expect(copy).toContain('min-inline-size: 1.5rem');
    expect(copy).toContain('min-block-size: 1.5rem');
  });

  test('every two-column list shares one label column width instead of sizing to its labels', () => {
    const row = declarations(
      ".cinder-description-list[data-cinder-variant='two-column'] .cinder-description-list__row",
    );
    expect(row).toContain('var(--cinder-description-list-label-size, 8.75rem)');
    expect(row).toContain('column-gap: 0;');
    expect(row).not.toContain('minmax(8rem');
  });
});

describe('description list round 4 fixes', () => {
  test('the two-column and fields variants read one label column token', () => {
    expect(stylesheet).not.toContain('--cinder-description-list-label-size, 10rem');
    expect(declarations(".cinder-description-list[data-cinder-variant='fields']")).toContain(
      'grid-template-columns: 8.75rem minmax(0, 1fr)',
    );
  });

  test('the copy button stays beside a long identifier, which wraps to make room for it', () => {
    expect(declarations('.cinder-description-list__identifier-group')).toContain(
      'flex-wrap: nowrap',
    );
  });

  test('an empty value that names an action is drawn in the accent text colour', () => {
    expect(declarations('.cinder-description-list__editable[data-cinder-prompt]')).toContain(
      'color: var(--cinder-accent-text)',
    );
  });
});
