/**
 * Loupe UI-264, round three: the attached track was a tone step with no edge, so the unselected
 * segments measured about 1.2:1 against it and the control did not read as a control. The track
 * draws the control edge as an inset ring (no layout space), a detached option draws it as its
 * border, and the tablist and the detached track, which have no track, draw none. happy-dom has no
 * layout engine, so the stylesheet is pinned.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

/** A value as one line, however the formatter wrapped it. */
const oneLine = (value: string | undefined): string =>
  (value ?? '').replace(/\s+/g, ' ').replaceAll('( ', '(').replaceAll(' )', ')');

describe('SegmentedControl track edge', () => {
  test('the attached track draws the control edge as an inset ring', () => {
    expect(oneLine(declarationsFor(css, '.cinder-segmented-control').get('box-shadow'))).toBe(
      'var(--_cinder-segmented-control-track-shadow, inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control))',
    );
  });

  test('a detached option edges itself with the control edge, not the exempt structural one', () => {
    const rule = declarationsFor(
      css,
      '.cinder-segmented-control[data-cinder-detached] .cinder-segmented-control-option',
    );
    expect(oneLine(rule.get('border'))).toBe(
      'var(--cinder-border-width) solid var(--_cinder-segmented-control-option-edge, var(--cinder-border-control))',
    );
  });

  test('a detached track and a tablist have no track edge', () => {
    expect(
      declarationsFor(css, '.cinder-segmented-control[data-cinder-detached]').get('box-shadow'),
    ).toBe('none');
    expect(
      declarationsFor(
        css,
        ".cinder-segmented-control[data-cinder-selection-mode='single'][data-cinder-variant='tablist']",
      ).get('box-shadow'),
    ).toBe('none');
  });
});
