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

import { declarationsFor } from '../../test/css-declarations.test-support.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: JsonViewer } = await import('./json-viewer.svelte');

afterEach(() => cleanup());

const stylesheetUrl = new URL('./json-viewer.css', import.meta.url);

describe('JsonViewer stylesheet', () => {
  test('the collapsed summary wraps instead of running past the viewer', () => {
    const summary = declarationsFor(stylesheetUrl, '.cinder-json-viewer__summary');
    expect(summary.has('white-space')).toBe(false);
    expect(summary.get('overflow-wrap')).toBe('anywhere');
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
  test('says plainly that the payload is too large and points at no action the viewer lacks', () => {
    const { container } = render(JsonViewer, { value: { blob: 'x'.repeat(300) }, maxBytes: 256 });
    const message = container.querySelector('.cinder-json-viewer__fallback')?.textContent ?? '';
    expect(message).toContain('Payload too large to display');
    expect(message).not.toMatch(/download|copy action/);
  });
});
