/**
 * A chip whose title wraps keeps its marker beside the first line of the title, never alone on a
 * line above it. The rules are pinned against the CSS source because happy-dom resolves no layout.
 */
import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./event-calendar.css', import.meta.url)).text();

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  return start === -1 ? '' : css.slice(start, css.indexOf('}', start));
}

test('the chip control aligns its items to the first line, not the middle of the block', () => {
  expect(rule('.cinder-event-calendar__control')).toContain('align-items: flex-start;');
});

test('the marker centres itself on the first text line', () => {
  expect(rule('.cinder-event-calendar__dot')).toContain(
    'margin-block-start: calc((1lh - var(--_cinder-event-calendar-dot-size)) / 2);',
  );
  expect(rule('.cinder-event-calendar__dot')).toContain(
    '--_cinder-event-calendar-dot-size: 0.5rem;',
  );
});

test('the title keeps a basis wide enough to sit beside the marker and wrap inside its own box', () => {
  expect(rule('.cinder-event-calendar__title')).toContain('flex: 1 1 6rem;');
});

test('a title that directly follows the marker has a zero basis so it never wraps below the dot', () => {
  expect(rule('.cinder-event-calendar__dot + .cinder-event-calendar__title')).toContain(
    'flex-basis: 0;',
  );
});

test('the continuation chevrons use the muted text token, not a solid status fill', () => {
  expect(rule('.cinder-event-calendar__event[data-continues-before]::before')).toContain(
    'color: var(--cinder-text-muted);',
  );
  expect(rule('.cinder-event-calendar__event[data-continues-after]::after')).toContain(
    'color: var(--cinder-text-muted);',
  );
});

test('the navigation group can shrink so a long Today label wraps inside its button', () => {
  expect(rule('.cinder-event-calendar__navigation')).toContain('min-inline-size: 0;');
});
