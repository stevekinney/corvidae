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
  // The keyboard and pointer journeys above cover opening, filtering and focus.
  // Exercise each option directly here, without scrolling the list on every pick.
  const labels = await choices.allTextContents();
  for (const [index, label] of labels.entries()) {
    if (index > 0) await page.locator('#chat-state').dispatchEvent('click');
    await choices.nth(index).dispatchEvent('mousedown');
    // Wait on the selected module's first painted frame. Retrying a locator assertion
    // with backoff after every import spends most of this inventory test sleeping.
    const ready = await page.waitForFunction((id) => {
      const example = document.querySelector(`[data-example="chat/${id}"]`);
      const child = example?.firstElementChild;
      if (!child?.checkVisibility({ visibilityProperty: true }) || !child.getClientRects().length)
        return undefined;
      return {
        problem: example?.querySelector('.example__problem')?.textContent,
        width: document.documentElement.scrollWidth,
      };
    }, scenarios[index]!);
    const result = (await ready.jsonValue())!;
    expect(result.problem, label).toBeUndefined();
    expect(result.width, label).toBeLessThanOrEqual(375);
    await ready.dispose();
  }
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
