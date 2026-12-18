/**
 * Round two of the design audit: round one's `white-space: nowrap` on the collapsed summary and on
 * short tokens moved the clipping from a timestamp to the card edge at 375px (the summary lost its
 * closing brace), and the focus ring of an inline node drew as two fragments. Asserted against the
 * stylesheet, since layout is not computed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse, type AtRule } from 'postcss';

import { setupHappyDom } from '@lostgradient/testing';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: JsonViewer } = await import('./json-viewer.svelte');

afterEach(() => cleanup());

const stylesheetUrl = new URL('./json-viewer.css', import.meta.url);

describe('JsonViewer stylesheet', () => {
  test('the caret, brace, summary and closing brace are one unit that drops below a long key', () => {
    expect(declarationsFor(stylesheetUrl, '.cinder-json-viewer__head').get('white-space')).toBe(
      'nowrap',
    );
    expect(declarationsFor(stylesheetUrl, '.cinder-json-viewer__toggle').get('flex-wrap')).toBe(
      'wrap',
    );
  });

  test('a key breaks inside a word only when longer than the viewer, never to make room', () => {
    const key = declarationsFor(stylesheetUrl, '.cinder-json-viewer__key');
    expect(key.get('overflow-wrap')).toBe('break-word');
    expect(key.get('max-inline-size')).toBe('100%');
  });

  test('a toggle is the whole row, so its ring is not a small box around the chevron', () => {
    const toggle = declarationsFor(stylesheetUrl, '.cinder-json-viewer__toggle');
    expect(toggle.get('display')).toBe('flex');
    expect(toggle.get('inline-size')).toBe('100%');
  });

  test('a short token stays on one line only inside a container wide enough to hold it', () => {
    expect(
      declarationsFor(stylesheetUrl, '.cinder-json-viewer__value[data-cinder-unbreakable]').has(
        'white-space',
      ),
    ).toBe(false);
    let guarded = false;
    parse(readFileSync(stylesheetUrl, 'utf8')).walkAtRules('container', (rule: AtRule) => {
      rule.walkRules((inner) => {
        if (inner.selector === '.cinder-json-viewer__value[data-cinder-unbreakable]')
          guarded = true;
      });
    });
    expect(guarded).toBe(true);
    // The gate sits below the width a phone gives a viewer inside a padded card (about 17rem).
    expect(readFileSync(stylesheetUrl, 'utf8')).toContain('@container (width >= 14rem) {');
    expect(declarationsFor(stylesheetUrl, '.cinder-json-viewer').get('container-type')).toBe(
      'inline-size',
    );
  });

  test('a node is a block, so its focus ring is one box', () => {
    expect(declarationsFor(stylesheetUrl, '.cinder-json-viewer__node').get('display')).toBe(
      'block',
    );
  });
});

describe('JsonViewer oversize fallback', () => {
  test('says plainly that the payload is too large and offers the one action it has: Copy JSON', () => {
    const { container } = render(JsonViewer, { value: { blob: 'x'.repeat(300) }, maxBytes: 256 });
    const fallback = container.querySelector('.cinder-json-viewer__fallback');
    expect(fallback?.querySelector('p')?.textContent).toContain('Payload too large to display');
    expect(fallback?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy JSON');
    expect(declarationsFor(stylesheetUrl, '.cinder-json-viewer__fallback').get('text-align')).toBe(
      'start',
    );
  });
});
