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
