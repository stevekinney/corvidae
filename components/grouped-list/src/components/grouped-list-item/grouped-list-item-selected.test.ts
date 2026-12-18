/**
 * A selected row is told apart by more than a tint: an accent bar runs down its start edge, a
 * shape cue that survives greyscale, a dim screen and dark mode. The rules are pinned against the
 * CSS source because happy-dom resolves no layout.
 */
import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./grouped-list-item.css', import.meta.url)).text();

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  return start === -1 ? '' : css.slice(start, css.indexOf('}', start));
}

test('a selected row draws an accent bar down its start edge that takes no press', () => {
  const bar = rule('.cinder-grouped-list-item--selected::before');
  expect(bar).toContain('inset-inline: 0;');
  expect(bar).toContain('margin-inline-end: auto;');
  expect(bar).toContain('background: var(--cinder-accent-solid);');
  expect(bar).toContain('pointer-events: none;');
});

test('the selected tint is strong enough to read in dark, 12 percent of the accent', () => {
  expect(rule('.cinder-grouped-list-item.cinder-grouped-list-item--selected')).toContain(
    'transparent 88%',
  );
});
