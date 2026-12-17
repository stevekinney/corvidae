/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import {
  FakeResizeObserver,
  flushAnimationFrames,
  setScrollMeasurements,
  setupAttachmentTests,
} from '@lostgradient/foundation/utilities/attachments-test-support.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();
setupAttachmentTests();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: CodeBlock } = await import('./code-block.svelte');

afterEach(cleanup);

// A line that runs past the block's end is cut by the viewport, so the block must say so (the
// attribute its end cue is drawn from) however it is made: with or without the shared fade
// classes, a copy button floating over its corner, or line numbers (X1, COR-2728). The cue
// itself is drawn by the stylesheet from this attribute.
describe('CodeBlock reports code that runs past its end edge', () => {
  const longLine = `SELECT ${'column_name, '.repeat(40)} FROM orders;`;
  for (const [name, props] of [
    ['a plain block', {}],
    ['a block with a floating Copy', { copyFloating: true }],
    ['a block with line numbers', { lineNumbers: true }],
    ['a block that asks for the shared fade', { scrollFadeVisible: true }],
  ] as const) {
    test(name, () => {
      const { container } = render(CodeBlock, { code: longLine, ...props });
      const viewport = container.querySelector<HTMLElement>('.cinder-code-block__viewport')!;

      // Nothing runs past the edge yet.
      setScrollMeasurements(viewport, {
        clientHeight: 40,
        scrollHeight: 40,
        clientWidth: 300,
        scrollWidth: 300,
        scrollLeft: 0,
      });
      for (const observer of FakeResizeObserver.instances) observer.trigger();
      flushAnimationFrames();
      expect(viewport.hasAttribute('data-cinder-overflows-inline-end')).toBe(false);

      // The line is wider than the viewport: code lies past the end edge.
      setScrollMeasurements(viewport, {
        clientHeight: 40,
        scrollHeight: 40,
        clientWidth: 300,
        scrollWidth: 900,
        scrollLeft: 0,
      });
      for (const observer of FakeResizeObserver.instances) observer.trigger();
      flushAnimationFrames();
      expect(viewport.hasAttribute('data-cinder-overflows-inline-end')).toBe(true);
    });
  }
});
