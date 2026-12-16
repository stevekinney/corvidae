import { describe, expect, test } from 'bun:test';

const stylesheet = await Bun.file(new URL('./diff-review.css', import.meta.url)).text();

function rule(selector: string): string {
  const start = stylesheet.indexOf(`\n  ${selector} {`);
  expect(start, `diff-review.css has a ${selector} rule`).toBeGreaterThan(-1);
  return stylesheet.slice(start, stylesheet.indexOf('}', start));
}

describe('the file list stays inside its column and reads as controls', () => {
  test('a path with no break in it wraps instead of widening the page', () => {
    expect(rule('.diff-review-file-list-path')).toContain('overflow-wrap: anywhere;');
    expect(rule('.diff-review-file-list-button')).toContain('min-inline-size: 0;');
    expect(rule('.diff-review-file-list-item')).toContain('min-inline-size: 0;');
  });

  test('the file button is at least a small control tall, starts its text logically, and shows hover and focus', () => {
    const button = rule('.diff-review-file-list-button');
    expect(button).toContain('min-block-size: var(--cinder-control-height-sm);');
    expect(button).toContain('text-align: start;');
    expect(stylesheet).toContain('.diff-review-file-list-button:hover');
    expect(stylesheet).toContain('.diff-review-file-list-button:focus-visible');
  });

  test('the open file carries an accent bar as well as a tint', () => {
    expect(rule(".diff-review-file-list-item[data-selected='true']")).toContain(
      'box-shadow: inset var(--cinder-ring-width) 0 0 var(--cinder-accent-solid);',
    );
  });
});

describe('the toolbar controls never stretch across the review', () => {
  test('the filter caps at 24rem and the export scope at 14rem', () => {
    expect(stylesheet).toContain('.diff-review-toolbar > .diff-review-toolbar-filter {');
    expect(rule('.diff-review-toolbar > .diff-review-toolbar-filter')).toContain(
      'max-inline-size: 24rem;',
    );
    expect(rule('.diff-review-toolbar > .diff-review-toolbar-scope')).toContain('flex: 0 1 14rem;');
  });
});
