/**
 * Round two of the design audit: the annotation control had a fixed width that clipped its plus at
 * a larger text size, the last unchanged row of a hunk read as part of the header band, and the
 * Show all action had no pressed state. Asserted against the stylesheet.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '../../test/css-declarations.test-support.ts';

const stylesheet = new URL('./source-diff-viewer.css', import.meta.url);

describe('SourceDiffViewer stylesheet', () => {
  test('the annotation control has a 24px floor and no fixed width', () => {
    const control = declarationsFor(stylesheet, '.cinder-source-diff-viewer__annotation-control');
    expect(control.get('min-inline-size')).toBe('1.5rem');
    expect(control.get('min-block-size')).toBe('1.5rem');
    expect(control.has('inline-size')).toBe(false);
    expect(control.has('block-size')).toBe(false);
  });

  test('every unchanged row shares one surface, distinct from the hunk header band', () => {
    const context = declarationsFor(
      stylesheet,
      ".cinder-source-diff-viewer__line[data-cinder-line-kind='context']",
    );
    const header = declarationsFor(stylesheet, '.cinder-source-diff-viewer__hunk-header');
    expect(context.get('background')).toBe('var(--cinder-surface)');
    expect(context.get('background')).not.toBe(header.get('background'));
  });

  test('the Show all action answers a press', () => {
    const pressed = declarationsFor(
      stylesheet,
      '.cinder-source-diff-viewer__show-all.cinder-button:active',
    );
    expect(pressed.get('background')).toBe('var(--cinder-surface-pressed)');
  });
});
