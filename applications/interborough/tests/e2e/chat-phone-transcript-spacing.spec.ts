/**
 * The Chat transcript on a 375px touch phone, holding the sample world's refund chat:
 * - the reply's line keeps every action on one line (Regenerate wrapped onto a line of its own
 *   when the model's name took the room; Reply details names the model instead);
 * - a step lines up with its "1 step" header, its icon in the chevron's column and its words on the
 *   header's text edge, rather than indented between the two;
 * - a waiting step's approval card follows the step at the group's gap, without the band that
 *   stands a step group apart from an answer, and no empty box takes a row gap at the
 *   transcript's end, and a phone keeps a short end fade, so none leaves a band of empty space.
 */
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { showcaseAddresses } from './showcase-routes.ts';

test('a phone transcript keeps its reply line whole, its steps aligned and no empty bands', async ({
  browser,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const address = showcaseAddresses(world)['/chats/:chat'];
  const context = await browser.newContext({
    viewport: { width: 375, height: 900 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(`${E2E_SHOWCASE_URL}${address}`);
    await expect(page.locator('main.weft-shell-outlet [data-view]').first()).toHaveAttribute(
      'data-state',
      'ready',
    );
    await expect(page.locator('article.cinder-approval-card').first()).toBeVisible();
    await expect(page.locator('.chat-message-regenerate-button').last()).toBeVisible();

    // One read of every box, so a layout change between reads cannot pass or fail it.
    const layout = await page.evaluate(() => {
      const shown = (element: Element) => element.getBoundingClientRect().height > 0;
      const line = [...document.querySelectorAll('.chat-message-line')]
        .filter((candidate) => candidate.querySelector('.chat-message-regenerate-button'))
        .at(-1)!;
      const tops = [
        ...line.querySelectorAll(
          'time, .chat-message-copy, .cinder-chat-reply-details__trigger, .chat-message-quote-button, .chat-message-regenerate-button',
        ),
      ].map((control) => Math.round(control.getBoundingClientRect().top));
      const row = [...document.querySelectorAll('.chat-tool-call-row')].filter(shown).at(-1)!;
      const timeline = row.closest('.chat-tool-call-timeline')!;
      const chevron = timeline.querySelector('.cinder-disclosure-trigger__chevron')!;
      const label = timeline.querySelector('.cinder-disclosure-trigger__label')!;
      const icon = row.querySelector('.chat-tool-call-status-icon')!;
      const words =
        row.querySelector('.chat-tool-call-label') ?? row.querySelector('.chat-tool-call-words')!;
      const transcript = document.querySelector('.chat-timeline')!;
      const emptyGapTakers = [...transcript.children]
        .filter((child) => getComputedStyle(child).display !== 'none')
        .filter((child) => child.getBoundingClientRect().height === 0)
        .filter((child) => !child.matches('.chat-timeline-focus-label'))
        .map((child) => child.className);
      return {
        lineTops: tops,
        modelShown:
          line.querySelector('.weft-chat-reply-model') !== null &&
          shown(line.querySelector('.weft-chat-reply-model')!),
        chevronLeft: chevron.getBoundingClientRect().left,
        labelLeft: label.getBoundingClientRect().left,
        iconLeft: icon.getBoundingClientRect().left,
        wordsLeft: words.getBoundingClientRect().left,
        rowToCard:
          row
            .closest('.chat-tool-call-group')!
            .querySelector('article.cinder-approval-card')!
            .getBoundingClientRect().top - row.getBoundingClientRect().bottom,
        emptyGapTakers,
        // The transcript rests at its end, so this is the room under its last row.
        cardToEnd:
          transcript.getBoundingClientRect().bottom -
          row
            .closest('.chat-tool-call-group')!
            .querySelector('article.cinder-approval-card')!
            .getBoundingClientRect().bottom,
      };
    });

    // One line: a wrapped control starts a whole line (about 32px) lower; the time's text box sits
    // a few pixels under the 24px buttons on the same line.
    expect(layout.lineTops.length).toBe(5);
    expect(
      Math.max(...layout.lineTops) - Math.min(...layout.lineTops),
      `reply line control tops ${layout.lineTops.join(', ')}`,
    ).toBeLessThan(12);
    expect(layout.modelShown).toBe(false);
    expect(Math.abs(layout.iconLeft - layout.chevronLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(layout.wordsLeft - layout.labelLeft)).toBeLessThanOrEqual(1);
    // The item's own margin and the group's gap: the 16px band under a step group came on top.
    expect(layout.rowToCard).toBeLessThanOrEqual(12);
    expect(layout.emptyGapTakers).toEqual([]);
    // The phone's padding and its short end fade; the row gap before the sentinel and a 24px fade's
    // clearance came on top.
    expect(layout.cardToEnd).toBeLessThanOrEqual(24);
  } finally {
    await context.close();
  }
});
