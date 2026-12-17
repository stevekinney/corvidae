/**
 * Round two of the design audit: header badges clipped their text at a large text size, the fold
 * action and detail triggers had no pressed state or wrapping, and a winning lane read the same as a
 * losing one at narrow widths. Asserted against the stylesheet, since layout is not computed.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '../../test/css-declarations.test-support.ts';

const stylesheet = new URL('./run-step-timeline.css', import.meta.url);

describe('RunStepTimeline stylesheet', () => {
  test('a header badge line height follows its text size', () => {
    const badge = declarationsFor(
      stylesheet,
      ".cinder-run-step-timeline__header .cinder-badge[data-cinder-size='xs']",
    );
    expect(badge.get('line-height')).toBe('1.25');
  });

  test('the fold action answers a press', () => {
    const pressed = declarationsFor(stylesheet, '.cinder-run-step-timeline__fold-action:active');
    expect(pressed.get('text-decoration')).toBe('underline');
    expect(pressed.get('background')).toBe('var(--cinder-surface-hover)');
  });

  test('a long detail title wraps inside its trigger', () => {
    const trigger = declarationsFor(
      stylesheet,
      '.cinder-run-step-timeline__details .cinder-collapsible__trigger',
    );
    expect(trigger.get('white-space')).toBe('normal');
    expect(trigger.get('max-inline-size')).toBe('100%');
  });

  test('a winning lane carries a second edge, so it reads at every width', () => {
    const won = declarationsFor(
      stylesheet,
      ".cinder-run-step-timeline__lane[data-cinder-outcome='won']",
    );
    expect(won.get('box-shadow')).toContain('var(--cinder-status-success-border)');
  });
});

describe('RunStepTimeline round three', () => {
  test('a running dot takes the accent colour, so it is not the grey of a canceled one', () => {
    const dot = declarationsFor(
      stylesheet,
      ".cinder-run-step-timeline .cinder-status-dot[data-cinder-status='info']",
    );
    expect(dot.get('--cinder-status-dot-color')).toBe('var(--cinder-accent-solid)');
  });

  test('a detail trigger is not pulled past the end of its step', () => {
    const trigger = declarationsFor(
      stylesheet,
      ".cinder-run-step-timeline__details .cinder-collapsible[data-cinder-variant='flat'] > .cinder-collapsible__trigger",
    );
    // The extra width is exactly the start pull-out, so the trigger's end edge is the step's edge.
    expect(trigger.get('margin-inline')).toBe('calc(-1 * var(--cinder-space-2)) 0');
    expect(trigger.get('inline-size')).toBe('calc(100% + var(--cinder-space-2))');
  });

  test('a detail trigger takes a hover surface, so label and chevron read as one row', () => {
    const css = Bun.file(stylesheet).text();
    return css.then((text) => {
      expect(text).toMatch(
        /@media \(hover: hover\) \{\s*\.cinder-run-step-timeline__details[^{]*:hover:not\(:disabled\) \{\s*background: var\(--cinder-surface-hover\);/,
      );
    });
  });

  test('a lane outcome badge never breaks its word and may drop whole to the next line', () => {
    const header = declarationsFor(stylesheet, '.cinder-run-step-timeline__lane-header');
    expect(header.get('flex-wrap')).toBe('wrap');
    const badge = declarationsFor(
      stylesheet,
      '.cinder-run-step-timeline__lane-header .cinder-badge',
    );
    expect(badge.get('white-space')).toBe('nowrap');
  });
});
