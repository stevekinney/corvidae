import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Frame, type Page } from '@playwright/test';

import { discoverExamples } from '../src/discover.ts';
import {
  openBuilder,
  previewFrame,
  selectContext,
  showInPreview,
  trackConsoleProblems,
} from './support/theme-builder.ts';

let problems: string[];
test.beforeEach(({ page }) => {
  problems = trackConsoleProblems(page);
});
test.afterEach(() => {
  expect(problems).toEqual([]);
});

async function chooseState(surface: Page | Frame, label: string) {
  await surface.locator('#chat-state').click();
  await surface.locator('#chat-state-search').fill(label);
  await surface
    .locator('#chat-state-listbox')
    .getByRole('option', { name: label, exact: true })
    .click();
  await expect(surface.locator('#chat-state')).toContainText(label);
}

test('Chat loads its own styles and only the selected example in the theme preview', async ({
  page,
}) => {
  await page.goto('/theme-builder/preview?scene=component:chat');
  const chat = page.locator('.cinder-chat').first();
  await expect(chat).toBeVisible();
  await expect(chat).toHaveCSS('--cinder-chat-message-max-width', '48rem');
  await expect(page.locator('[data-example^="chat/"]')).toHaveCount(1);
  await expect(page.locator('[data-example="chat/basic"]')).toContainText(
    'Can you summarize this plan?',
  );
});

test('Everything and Show > Chat keep the chosen state while the theme changes', async ({
  page,
}) => {
  await openBuilder(page, { width: 1280, height: 900 });
  const frame = await previewFrame(page);
  await expect(frame.getByTestId('everything').locator('.cinder-chat')).toBeVisible();
  await chooseState(frame, 'With tool approval');
  await expect(frame.locator('[data-example="chat/with-tool-approval"]')).toContainText(
    'Deploy the latest build',
  );
  await showInPreview(page, 'Chat', 'Components');
  await chooseState(frame, 'Transcript: a reply that is streaming');
  const streaming = frame.locator('[data-example="chat/transcript-streaming"] .cinder-chat');
  await expect(streaming).toContainText('Looking up order 4398');
  const spinner = streaming.locator('.cinder-tool-call-rail__marker .cinder-spinner').first();
  await expect(spinner).toBeVisible();
  expect(
    await spinner.evaluate((node) => {
      const arc = node.querySelector('svg')!;
      const original = arc.style.cssText;
      try {
        arc.style.animation = 'none';
        arc.style.transform = 'rotate(45deg)';
        const marker = node.parentElement!;
        return marker.scrollWidth - marker.clientWidth;
      } finally {
        arc.style.cssText = original;
      }
    }),
  ).toBeLessThanOrEqual(1);
  const color = await streaming.evaluate((element) => getComputedStyle(element).color);
  await selectContext(page, { colorMode: 'dark', motion: 'reduced' });
  await expect(streaming).toContainText('Looking up order 4398');
  await expect
    .poll(() => streaming.evaluate((element) => getComputedStyle(element).color))
    .not.toBe(color);
});

test('the Chat Playground can search, switch and restart a working example by keyboard', async ({
  page,
}) => {
  await page.goto('/page/chat');
  const playground = page.locator('.dx-playground');
  const control = playground.locator('#chat-state');
  await expect(playground.locator('[data-example-preview-ready]')).toBeVisible();
  await expect(control).toContainText('Basic chat');
  const widths = playground.getByRole('radiogroup', { name: 'Stage width' });
  await widths.getByRole('radio', { name: 'Mobile' }).click();
  await expect(playground.locator('.dx-stage')).toHaveCSS('width', '375px');
  await widths.getByRole('radio', { name: 'Full' }).click();
  await control.press('Enter');
  const search = page.locator('#chat-state-search');
  await search.fill('zzzzz');
  await expect(
    page.getByRole('group', { name: 'Chat state' }).getByText(/No chat states match/),
  ).toBeVisible();
  await search.fill('Adapter-driven streaming');
  await search.press('Enter');
  await expect(control).toBeFocused();
  await expect(playground).toContainText('No messages yet');
  const editor = playground.getByRole('textbox');
  await expect(editor).toHaveCSS('white-space', 'pre-wrap');
  await editor.fill('Please summarize this order.');
  await editor.press('Enter');
  await expect(playground).toContainText('Please summarize this order.');
  await playground.getByRole('button', { name: 'Restart example' }).click();
  await expect(playground).toContainText('No messages yet');
  await expect(playground).not.toContainText('Please summarize this order.');
});

test('interrupted tools follow their request and leave room for recovery', async ({ page }) => {
  await page.goto('/theme-builder/preview?scene=component:chat');
  for (const kind of ['changing', 'reading']) {
    await chooseState(page, `Transcript: interrupted while a ${kind} tool ran`);
    const chat = page.locator('.cinder-chat');
    const rail = chat.locator('.cinder-tool-call-rail');
    const reason = chat.locator('.chat-note__reason');
    const retry = chat.getByRole('button', { name: 'Retry', exact: true });
    await expect(rail).toBeVisible();
    await expect(reason).toContainText(
      kind === 'changing' ? 'may have run' : 'nothing was changed',
    );
    for (const width of [1280, 320]) {
      await resizeAndSettle(page, { width, height: 900 });
      const layout = await chat.evaluate((element) => {
        const bounds = (selector: string) =>
          element.querySelector(selector)!.getBoundingClientRect();
        const request = bounds('.chat-message-wrapper[data-role="user"] .chat-message-body');
        const call = bounds('.cinder-tool-call-rail');
        const note = bounds('.chat-note__reason');
        const action = bounds('.chat-note__action');
        return {
          afterRequest: call.top >= request.bottom,
          afterCall: note.top >= call.bottom,
          belowNote: action.top >= note.bottom,
        };
      });
      expect(layout.afterRequest).toBe(true);
      expect(layout.afterCall).toBe(true);
      if (width === 320) expect(layout.belowNote).toBe(true);
    }
    await retry.click();
    if (kind === 'changing') {
      const approve = page.getByRole('button', { name: 'Approve retry' });
      await expect(approve).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(retry).toBeVisible();
      await retry.click();
      await approve.click();
      await expect(chat).toContainText('You approved another refund attempt');
    } else {
      await expect(chat).toContainText('Order 4471 was delivered Monday');
    }
    await expect(retry).toHaveCount(0);
  }
});

test('all discovered Chat states render individually at phone width', async ({ page }) => {
  await resizeAndSettle(page, { width: 375, height: 812 });
  await page.goto('/theme-builder/preview?scene=component:chat');
  await page.locator('#chat-state').click();
  const choices = page.locator('#chat-state-listbox').getByRole('option');
  const scenarios = await discoverExamples('chat');
  await expect(choices).toHaveCount(scenarios.length);
  const sheet = page.getByRole('group', { name: 'Chat state' });
  const titleOffset = await sheet.evaluate((panel) => {
    const title = document.createRange();
    title.selectNodeContents(panel.querySelector('.cinder-popover__sheet-title')!);
    const text = title.getBoundingClientRect();
    const icon = panel.querySelector('.cinder-popover__sheet-close svg')!.getBoundingClientRect();
    return Math.abs(text.top + text.height / 2 - (icon.top + icon.height / 2));
  });
  expect(titleOffset).toBeLessThanOrEqual(1);
  const searchLabel = sheet.locator('label[for="chat-state-search"]');
  await expect(searchLabel).toBeVisible();
  const title = sheet.locator('.cinder-popover__sheet-title');
  const titleBox = await title.boundingBox();
  const labelBox = await searchLabel.boundingBox();
  expect(titleBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  expect(titleBox?.x).toBe(labelBox?.x);
  // The keyboard and pointer journeys above cover the picker. Keep this inventory in
  // the page so tracing does not take a DOM snapshot for every menu selection.
  const results = await page.evaluate(async (ids) => {
    const results = [];
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    for (const [index, id] of ids.entries()) {
      if (index > 0) document.querySelector<HTMLElement>('#chat-state')!.click();
      const option = () =>
        document.querySelectorAll<HTMLElement>('#chat-state-listbox [role="option"]')[index];
      while (!option()) await frame();
      option()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      for (;;) {
        const example = document.querySelector(`[data-example="chat/${id}"]`);
        const child = example?.firstElementChild;
        if (child?.checkVisibility({ visibilityProperty: true }) && child.getClientRects().length) {
          results.push({
            id,
            problem: example?.querySelector('.example__problem')?.textContent,
            width: document.documentElement.scrollWidth,
          });
          break;
        }
        await frame();
      }
    }
    return results;
  }, scenarios);
  expect(results.map(({ id }) => id)).toEqual(scenarios);
  for (const { id, problem, width } of results) {
    expect(problem, id).toBeUndefined();
    expect(width, id).toBeLessThanOrEqual(375);
  }
});

test('Kitchen Sink controls keep their labels and keyboard targets at phone width', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 375, height: 812 });
  await page.goto('/theme-builder/preview');
  const settings = page.getByTestId('everything-settings');
  const toggle = settings.getByRole('switch').first();
  const label = settings.locator('label.cinder-toggle-field__label').first();
  await expect(label).toHaveAttribute('for', (await toggle.getAttribute('id'))!);
  const checked = await toggle.isChecked();
  await label.click();
  await expect(toggle).toBeChecked({ checked: !checked });

  const thumb = settings.getByRole('slider').first();
  // The hover halo is painted on the thumb pseudo-element, which computed style cannot read.
  const slider = settings.locator('.cinder-slider').first();
  await slider.scrollIntoViewIfNeeded();
  const resting = await slider.screenshot({ animations: 'disabled' });
  const track = (await thumb.boundingBox())!;
  const share = await thumb.evaluate((node: HTMLInputElement) => {
    const { value, min, max } = node;
    return (Number(value) - Number(min)) / (Number(max) - Number(min));
  });
  // The input spans the track, so the pointer goes to where its thumb sits.
  await page.mouse.move(
    track.x + track.height / 2 + share * (track.width - track.height),
    track.y + track.height / 2,
  );
  await expect
    .poll(async () => {
      const hovered = await slider.screenshot({ animations: 'disabled' });
      return hovered.equals(resting);
    })
    .toBe(false);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const prefixed = page.locator('.cinder-select__prefix:visible').first();
  await expect(prefixed).toBeVisible();
  const value = prefixed.locator('..').locator('.cinder-select__value');
  await expect(value).toBeVisible();
  expect(await value.evaluate((node) => node.clientWidth)).toBeGreaterThan(0);
});

test('enlarged Chat messages keep list items, step titles and suggested replies readable', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 320, height: 900 });
  await page.goto('/theme-builder/preview');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const chat = page.locator('[aria-labelledby="everything-chat"]');
  async function expectTextToFit(selector: string) {
    const parts = chat.locator(selector);
    await expect(parts.first()).toBeVisible();
    expect(
      await parts.evaluateAll((nodes) =>
        nodes
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent),
      ),
    ).toEqual([]);
  }
  await expectTextToFit('.message-content-preview ol li');
  const timeline = chat.getByRole('log');
  await expect
    .poll(() => timeline.evaluate((node) => node.scrollHeight - node.clientHeight))
    .toBeLessThanOrEqual(1);
  await chooseState(page, 'With reasoning and steps');
  await expectTextToFit('.chat-step-body');
  await expectTextToFit('.chat-reasoning-label');
  await chooseState(page, 'With suggested replies');
  await expectTextToFit('.chat-suggestion-chip');
  await expectTextToFit('.message-content-preview ul li');
  const lastItem = chat.locator('.message-content-preview ul li').last();
  const splitWords = await lastItem.evaluate((item) => {
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    const split: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
        const word = document.createRange();
        word.setStart(node, match.index);
        word.setEnd(node, match.index + match[0].length);
        if (word.getClientRects().length > 1) split.push(match[0]);
      }
    }
    return split;
  });
  expect(splitWords).toEqual([]);
});

test('tool steps and file names leave room for their actions with enlarged text', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 320, height: 900 });
  await page.goto('/theme-builder/preview?scene=component:chat');
  await chooseState(page, 'With tool approval');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const row = page.locator('.chat-tool-call-row');
  await expect(row).toBeVisible();
  const title = row.locator('.chat-tool-call-label');
  await expect(title).toHaveText('Using deploy to production');
  expect(await title.evaluate((node) => node.clientWidth)).toBeGreaterThan(0);
  expect(await row.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await chooseState(page, 'Composer with attachment errors');
  const files = page.locator('button.chat-attachment-preview-main');
  await expect(files.first()).toBeVisible();
  await expect
    .poll(() =>
      files.evaluateAll((buttons) =>
        buttons.every(
          (button) =>
            button.scrollWidth <= button.clientWidth + 1 &&
            button.querySelector('.chat-attachment-preview-stem')!.clientWidth > 0,
        ),
      ),
    )
    .toBe(true);
});

for (const width of [320, 1280]) {
  test(`expanded approval details keep the entire decision above the composer at ${width}px`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/theme-builder/preview?scene=component:chat');
    await chooseState(page, 'With tool approval');
    const approval = page.locator('[data-cinder-tool-approval]');
    const approve = approval.getByRole('button', { name: 'Approve', exact: true });
    const editor = page.getByRole('textbox');
    const argumentsToggle = page.locator('.chat-tool-call-row');
    const inputToggle = approval.getByRole('button', { name: 'Input', exact: true });
    async function expectDecisionAboveComposer() {
      const decision = (await approve.boundingBox())!;
      const composer = (await editor.boundingBox())!;
      expect(decision.y + decision.height).toBeLessThanOrEqual(composer.y);
    }
    await argumentsToggle.click();
    const payload = page.locator('.tool-payload-code .cinder-code-block__viewport');
    await expect(payload).toContainText('production');
    expect(
      await payload.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    await expectDecisionAboveComposer();
    await argumentsToggle.click();
    await inputToggle.click();
    await expect(inputToggle).toHaveAttribute('aria-expanded', 'true');
    await expectDecisionAboveComposer();
  });
}

test('expanded preview remains scrollable at 200% text in landscape', async ({ page }) => {
  await resizeAndSettle(page, { width: 812, height: 375 });
  await page.goto('/page/chat?focus=1');
  await expect(page.locator('.dx-playground .cinder-chat')).toBeVisible();
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await expect(
    page.getByRole('main', { name: 'Playground' }).locator('.cinder-chat'),
  ).toBeVisible();
  const stage = page.locator('.dx-playground .dx-stage');
  expect(await stage.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(
    1,
  );
});
