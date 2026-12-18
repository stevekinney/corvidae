/**
 * A reply's line under its text (the time, Copy, Reply details, Quote, Retry and Branch) on a phone
 * (COR-3316). One read of every control's box, so a layout change between reads cannot pass or fail
 * it: a control that wrapped starts a whole line (about 32px) lower than the time beside it.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect } from './fixtures.ts';

/** The controls a reply's line holds, whichever of them the reply has. */
const LINE_CONTROLS = [
  'time',
  '.chat-message-copy',
  '.cinder-chat-reply-details__trigger',
  '.chat-message-quote-button',
  '.chat-message-regenerate-button',
  '.cinder-chat-branch-action',
].join(', ');

/** Asserts the last reply's line that offers Branch keeps all its controls on one row. */
export async function expectReplyLineOnOneRow(page: Page): Promise<void> {
  const read = await page.evaluate((selector) => {
    const line = [...document.querySelectorAll('.chat-message-line')]
      .filter((candidate) => candidate.querySelector('.cinder-chat-branch-action') !== null)
      .at(-1);
    if (line === undefined) return null;
    return [...line.querySelectorAll(selector)]
      .map((control) => ({
        name: control.className || control.tagName,
        box: control.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.height > 0)
      .map(({ name, box }) => ({
        name: name.split(' ').at(-1) ?? '',
        center: Math.round(box.top + box.height / 2),
        left: Math.round(box.left),
        width: Math.round(box.width),
        column: Math.round(line.getBoundingClientRect().width),
      }));
  }, LINE_CONTROLS);
  expect(read, 'a reply line with Branch').not.toBeNull();
  const controls = read ?? [];
  const centers = controls.map((control) => control.center);
  expect(
    Math.max(...centers) - Math.min(...centers),
    `reply line controls at ${page.viewportSize()?.width}px: ${JSON.stringify(controls)}`,
  ).toBeLessThan(12);
}

/**
 * Asserts the reply's line stays on one row at a 320 and a 375 phone, and leaves the page at the
 * width it had.
 */
export async function expectReplyLineOnOneRowAtPhoneWidths(page: Page): Promise<void> {
  const original = page.viewportSize();
  if (original === null) throw new Error('A reply line check needs a fixed viewport.');
  try {
    for (const width of [375, 320]) {
      await resizeAndSettle(page, { width, height: original.height });
      await expectReplyLineOnOneRow(page);
    }
  } finally {
    await resizeAndSettle(page, original);
  }
}
