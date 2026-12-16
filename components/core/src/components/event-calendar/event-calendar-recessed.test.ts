/**
 * Out-of-month days paint `--cinder-surface-recessed` (Loupe audit decisions, 2026-12-15). The dark
 * inset is lighter than the surface by design, so reusing it made those days read as raised; the
 * recessed token is the inset in light and the canvas in dark. The rule is pinned against the CSS
 * source because happy-dom resolves no layout or `light-dark()`.
 */
import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./event-calendar.css', import.meta.url)).text();

test('an out-of-month cell paints the recessed surface, not the inset', () => {
  const rule = css.match(/\.cinder-event-calendar__cell\[data-outside\] \{[^}]*\}/)?.[0] ?? '';
  expect(rule).toContain('background: var(--cinder-surface-recessed);');
  expect(rule).not.toContain('--cinder-surface-inset');
});
