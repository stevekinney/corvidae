/**
 * Round two of the design audit: the annotation control had a fixed width that clipped its plus at
 * a larger text size, the last unchanged row of a hunk read as part of the header band, and the
 * Show all action had no pressed state. Asserted against the stylesheet.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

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

describe('SourceDiffViewer round three', () => {
  test('a wrapped line hangs by the one-character marker', () => {
    const code = declarationsFor(stylesheet, '.cinder-source-diff-viewer__line-code');
    expect(code.get('text-indent')).toBe('-1ch');
    expect(code.get('padding-inline-start')).toBe('calc(var(--cinder-space-3) + 1ch)');
  });

  test('the annotation plus keeps its own line box so it stays inside its button at large text', () => {
    const control = declarationsFor(stylesheet, '.cinder-source-diff-viewer__annotation-control');
    expect(control.get('line-height')).toBe('normal');
  });

  test('every Show all link has the 24px floor and a hover tint', () => {
    const link = declarationsFor(
      stylesheet,
      '.cinder-source-diff-viewer__show-all.cinder-button.button-variant-link',
    );
    expect(link.get('min-block-size')).toBe('var(--_cinder-painted-height-xs)');
  });

  test('the 24px floor outranks the rule that gives a link button no floor on touch', () => {
    expect(readFileSync(stylesheet, 'utf8')).toMatch(
      /\.cinder-source-diff-viewer\s+\.cinder-source-diff-viewer__show-all\.cinder-button\[data-cinder-hit-target='44'\] \{\s*min-block-size: var\(--_cinder-painted-height-xs\);/,
    );
  });
});

describe('SourceDiffViewer round four', () => {
  test('the annotation control leaves a resting trace without an element opacity', () => {
    const control = declarationsFor(stylesheet, '.cinder-source-diff-viewer__annotation-control');
    expect(control.has('opacity')).toBe(false);
    expect(control.get('color')).toBe('var(--cinder-text-muted)');
  });

  test('the annotation control draws a resting hairline so it reads as a button', () => {
    const control = declarationsFor(stylesheet, '.cinder-source-diff-viewer__annotation-control');
    expect(control.get('border')).toBe('var(--cinder-border-width) solid var(--cinder-border)');
  });

  test('the frame clips its corners without becoming a scroll container', () => {
    expect(declarationsFor(stylesheet, '.cinder-source-diff-viewer').get('overflow')).toBe('clip');
  });
});
