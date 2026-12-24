import { describe, expect, test } from 'bun:test';

const source = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
const css = source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');

describe('SelectableRow selected and title cues', () => {
  test('a selected row is told apart by a bar at the inline start, not by tint alone', () => {
    expect(css).toMatch(
      /\.cinder-selectable-row\[data-cinder-selected\]::before \{[^}]*inset-inline: 0;[^}]*margin-inline-end: auto;[^}]*background: var\(--cinder-accent-solid\);/,
    );
    expect(css).toMatch(
      /\.cinder-selectable-row\[data-cinder-selected\] \{[^}]*background: var\(--cinder-accent-soft-background\);/,
    );
  });

  test('the bar runs the full height of the row, and the corners it touches are square', () => {
    const bar =
      /\.cinder-selectable-row\[data-cinder-selected\]::before \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(bar).toContain('inset-block: 0;');
    expect(bar).not.toContain('border-radius');
    expect(css).toMatch(
      /\.cinder-selectable-row\[data-cinder-selected\] \{[^}]*border-start-start-radius: 0; border-end-start-radius: 0;/,
    );
  });

  test('the title is semibold at base so it leads the description in every layout', () => {
    expect(css).toMatch(
      /\.cinder-selectable-row__title \{ font-size: var\(--cinder-text-sm\); font-weight: var\(--cinder-font-semibold\); \}/,
    );
  });

  test('the leading mark sits on the title first line, not the middle of the body', () => {
    expect(css).toMatch(
      /\.cinder-selectable-row__leading \{[^}]*align-self: start;[^}]*min-block-size: calc\(var\(--cinder-text-sm\) \* var\(--cinder-leading-snug\)\);/,
    );
  });
});
