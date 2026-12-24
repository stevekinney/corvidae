/**
 * Round two of the design audit: header badges clipped their text at a large text size, the fold
 * action and detail triggers had no pressed state or wrapping, and a winning lane read the same as a
 * losing one at narrow widths. Asserted against the stylesheet, since layout is not computed.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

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

  test('a winning lane colours its divider and draws no thicker edge (COR-1821)', () => {
    const won = declarationsFor(
      stylesheet,
      ".cinder-run-step-timeline__lane[data-cinder-outcome='won']",
    );
    expect(won.get('border-color')).toBe('var(--cinder-status-success-border)');
    expect(won.has('border-inline-start')).toBe(false);
  });

  test('a lane is a flat column with a divider, not a card inside the group', () => {
    const lane = declarationsFor(stylesheet, '.cinder-run-step-timeline__lane');
    expect(lane.get('border')).toBe('0');
    expect(lane.get('border-inline-start')).toContain('var(--cinder-border-width)');
    expect(lane.has('background')).toBe(false);
  });

  test('a pending step keeps its title at body text; only the marker is dim', async () => {
    const text = await Bun.file(stylesheet).text();
    expect(text).not.toMatch(/data-cinder-status='pending'\]\s*\.cinder-run-step-timeline__label/);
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
    // The trigger is only as wide as its label and chevron, so the chevron sits beside the label,
    // and it never reaches past the step's end edge by more than its start pull-out.
    expect(trigger.get('margin-inline')).toBe('calc(-1 * var(--cinder-space-2)) 0');
    expect(trigger.get('inline-size')).toBe('fit-content');
    expect(trigger.get('max-inline-size')).toBe('calc(100% + var(--cinder-space-2))');
    expect(trigger.get('justify-content')).toBe('flex-start');
  });

  test('a detail trigger takes a hover surface, so label and chevron read as one row', () => {
    const css = Bun.file(stylesheet).text();
    return css.then((text) => {
      expect(text).toMatch(
        /@media \(hover: hover\) \{\s*\.cinder-run-step-timeline__details[^{]*:hover:not\(\[aria-disabled='true'\]\) \{\s*background: var\(--cinder-surface-hover\);/,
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
