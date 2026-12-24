/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';

import { ChangeMarks } from './theme-preview-change-marks.ts';

setupHappyDom();

afterEach(() => document.body.replaceChildren());

/** Happy-dom computes no defaults and lays nothing out, so both are given here. */
function unclipped(element: HTMLElement): HTMLElement {
  Object.assign(element.style, {
    visibility: 'visible',
    overflowX: 'visible',
    overflowY: 'visible',
    clipPath: 'none',
  });
  return element;
}

function placed(parent: Element): HTMLElement {
  const element = unclipped(document.createElement('div'));
  element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
  parent.append(element);
  return element;
}

describe('the change outlines', () => {
  test('a changed part inside another changed part is not outlined again', () => {
    unclipped(document.body);
    const outer = placed(document.body);
    const inner = placed(placed(outer));
    const beside = placed(document.body);
    const marks = new ChangeMarks(document);
    // Booleans, because a failing element comparison prints the whole window.
    const shown = marks.show([outer, inner, beside], true);
    expect(shown.length).toBe(2);
    expect(shown[0] === outer && shown[1] === beside).toBe(true);
    marks.clear();
  });
});
