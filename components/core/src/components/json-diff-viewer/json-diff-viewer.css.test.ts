/**
 * Round two of the design audit: Button's link variant (`min-height: 0`, two classes) beat the
 * viewer's one-class 24px floor, so the controls measured 22px; a long key left its value floating
 * beside the key's first line; and a 200-row page made the whole document thousands of pixels tall.
 * Asserted against the stylesheet, since layout is not computed.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import { declarationsFor, hasRule } from '../../test/css-declarations.test-support.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: JsonDiffViewer } = await import('./json-diff-viewer.svelte');

afterEach(() => cleanup());

const stylesheet = new URL('./json-diff-viewer.css', import.meta.url);

describe('JsonDiffViewer stylesheet', () => {
  test('the controls name Button’s own class, so the 24px floor outranks the link variant', () => {
    const selector = '.cinder-json-diff-viewer .cinder-json-diff-viewer__button.cinder-button';
    expect(hasRule(stylesheet, selector)).toBe(true);
    const declarations = declarationsFor(stylesheet, selector);
    expect(declarations.get('min-block-size')).toBe('1.5rem');
    expect(declarations.get('white-space')).toBe('normal');
  });

  test('the viewer scrolls inside a capped height instead of growing the page', () => {
    expect(declarationsFor(stylesheet, '.cinder-json-diff-viewer').get('max-block-size')).toBe(
      '40rem',
    );
  });

  test('a long key stacks its value beneath it', () => {
    const row = declarationsFor(stylesheet, '.cinder-json-diff-viewer__row[data-cinder-long-key]');
    expect(row.get('grid-template-columns')).toBe('auto minmax(0, 1fr)');
  });

  test('a row holding a nested list has no inline padding, so tinted rows share a right edge', () => {
    const declarations = declarationsFor(
      stylesheet,
      '.cinder-json-diff-viewer__row:has(> .cinder-json-diff-viewer__list)',
    );
    expect(declarations.get('padding-inline')).toBe('0');
  });
});

describe('JsonDiffViewer long keys and focus', () => {
  test('a key over 32 characters marks its row, a short one does not', () => {
    const longKey = 'segment-'.repeat(6);
    const { container } = render(JsonDiffViewer, {
      before: { [longKey]: 'queued', short: 'a' },
      after: { [longKey]: 'running', short: 'b' },
    });
    const rows = [...container.querySelectorAll('.cinder-json-diff-viewer__row')];
    const marked = rows.filter((row) => row.hasAttribute('data-cinder-long-key'));
    expect(marked).toHaveLength(1);
    expect(marked[0]?.textContent).toContain(longKey);
  });

  test('the scrolling viewer is keyboard focusable', () => {
    const { container } = render(JsonDiffViewer, { before: { a: 1 }, after: { a: 2 } });
    expect(container.querySelector('.cinder-json-diff-viewer')?.getAttribute('tabindex')).toBe('0');
  });
});
