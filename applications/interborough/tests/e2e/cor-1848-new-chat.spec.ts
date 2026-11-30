/**
 * New chat and the chat list (COR-1848): a new chat is built around the composer (a greeting, the
 * agent's example prompts, the other agents as one row, the agent chosen from a pill inside the
 * composer and no agent list in the header), the chat list sits beside the open chat with the
 * chats that need the person first, and C starts a new chat from anywhere. The page is the real
 * application against the real host.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { newThreadId, releaseBarrier, runToEnd } from './chat-support.ts';
import { E2E_DEFAULT_AGENT } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

const composer = (page: Page) => page.getByRole('textbox');

// A new chat with no `?agent=` starts with the host's default agent, the barrier agent
// (`E2E_DEFAULT_AGENT`), which holds its run until the barrier is released.
test.afterEach(async ({ request }) => {
  await releaseBarrier(request);
});
const transcript = (page: Page) => page.getByRole('region', { name: 'Chat conversation' });

/**
 * Opens the chat's details from the breadcrumb and checks the agent it names, then closes them. The
 * details name the agent by its name alone, a link to its page (COR-2438, criterion 16d), so the
 * identifier is read from where the link goes, never from a monospaced identifier beside it.
 */
async function expectAgent(page: Page, title: string, identifier: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('button', { name: title })
    .click();
  const details = page.getByTestId('chat-details');
  await expect(details.locator('a.weft-chat-details__agent')).toHaveAttribute(
    'href',
    new RegExp(`/agents/${encodeURIComponent(identifier)}$`),
  );
  await expect(details.locator('code')).toHaveCount(0);
  await page.keyboard.press('Escape');
}

test.describe('a new chat', () => {
  test('is built around the composer: the agent pill is in the composer, and the header holds no agent list', async ({
    page,
  }) => {
    await page.goto('/chats/new');

    const pill = page.getByRole('combobox', { name: 'Agent' });
    await expect(pill).toBeVisible();
    // The pill names the agent in words ("Barrier"), not by its identifier.
    await expect(pill).toContainText(new RegExp(E2E_DEFAULT_AGENT, 'i'));
    // The pill is the top row of the composer's own bordered surface, above its text, and not in
    // the header above the page.
    expect(await pill.evaluate((element) => element.closest('header') === null)).toBe(true);
    expect(await pill.evaluate((element) => element.closest('form.chat-input') !== null)).toBe(
      true,
    );
    const { composerBox, pillBox } = await readBoxes(page, {
      composerBox: composer(page),
      pillBox: pill,
    });
    expect(pillBox.y).toBeLessThan(composerBox.y);
    // One agent control, no agent card, and the greeting is the one title: no header over it.
    await expect(page.getByRole('combobox', { name: 'Agent' })).toHaveCount(1);
    await expect(page.getByTestId('agent-card')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(
      page.getByTestId('new-chat-welcome').getByRole('heading', { level: 1 }),
    ).toHaveCount(1);
    await expect(page.getByTestId('chat-header')).toHaveCount(0);
  });

  test('lists no row of its own, and becomes the chat without a reload', async ({ page }) => {
    await page.goto('/chats/new');
    const list = page.getByRole('region', { name: 'Chats' });
    // The list is the chats there are: a chat nothing has started yet is the pane, not a row.
    await expect(list.locator('[aria-current="true"]')).toHaveCount(0);
    await page.evaluate(() => {
      Reflect.set(window, '__stillHere', true);
    });

    await composer(page).fill('Hello from the new chat');
    await composer(page).press('Enter');

    await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))[^/?]+$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hello from the new chat');
    expect(await page.evaluate(() => Reflect.get(window, '__stillHere'))).toBe(true);
    // The Bureau lists the chat now, and the list marks it as the open one.
    await expect(list.locator('[aria-current="true"]')).toContainText('Hello from the new chat');
  });

  test('gives a fresh chat to the C shortcut and to New chat straight after one started', async ({
    page,
  }) => {
    await page.goto('/chats/new');
    await composer(page).fill('The first chat');
    await composer(page).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('The first chat');
    const firstAddress = page.url();

    // C from outside a field, then New chat.
    await page.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('c');
    await expect(page).toHaveURL(/\/chats\/new$/);
    await expect(page.getByTestId('new-chat-welcome')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('The first chat');
    await composer(page).fill('The second chat');
    await composer(page).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('The second chat');
    expect(page.url()).not.toBe(firstAddress);
    await expect(transcript(page)).not.toContainText('The first chat');

    await page
      .getByRole('region', { name: 'Chats' })
      .getByRole('link', { name: 'New chat' })
      .first()
      .click();
    await expect(page).toHaveURL(/\/chats\/new$/);
    await expect(page.getByTestId('new-chat-welcome')).toBeVisible();
    await composer(page).fill('The third chat');
    await composer(page).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('The third chat');
    await expect(transcript(page)).not.toContainText('The second chat');
  });

  test('keeps the transcript and the agent when the window crosses the list line', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 1280, height: 800 });
    await page.goto('/chats/new?agent=demo:assistant');
    await composer(page).fill('A chat to resize');
    await composer(page).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('A chat to resize');
    const address = page.url();

    await resizeAndSettle(page, { width: 600, height: 800 });
    await expect(page.getByRole('region', { name: 'Chats' })).toHaveCount(0);
    await expect(transcript(page)).toContainText('A chat to resize');
    await expectAgent(page, 'A chat to resize', 'demo:assistant');

    await resizeAndSettle(page, { width: 1280, height: 800 });
    await expect(page.getByRole('region', { name: 'Chats' })).toBeVisible();
    await expect(transcript(page)).toContainText('A chat to resize');
    await expectAgent(page, 'A chat to resize', 'demo:assistant');
    expect(page.url()).toBe(address);
    await expect(page.getByTestId('new-chat-welcome')).toHaveCount(0);
  });
});

test.describe('the chat list beside the open chat', () => {
  test('lists a chat that needs you with Waiting on you and keeps the open chat beside it', async ({
    page,
    request,
  }) => {
    const waiting = newThreadId('cor-1848-waiting');
    const finished = newThreadId('cor-1848-finished');
    await runToEnd(request, 'demo:request-human-input', waiting, 'A chat that asks me a question');
    await runToEnd(request, 'demo:assistant', finished, 'A chat that finished');
    await resizeAndSettle(page, { width: 1280, height: 900 });

    await page.goto(`/chats/${finished}`);

    const list = page.getByRole('region', { name: 'Chats' });
    await expect(list.locator(`[data-chat="${waiting}"]`)).toContainText('Waiting on you');
    // Both panes are on screen: the list, and the conversation of the chat named by the address.
    await expect(list.locator(`[data-chat="${finished}"] a`)).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.getByRole('region', { name: 'Open chat' })).toContainText(
      'A chat that finished',
    );

    await list.locator(`[data-chat="${waiting}"] a`).click();

    await expect(page).toHaveURL(new RegExp(`/chats/${waiting}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'A chat that asks me a question',
    );
    await expect(list.locator(`[data-chat="${finished}"]`)).toBeVisible();
  });

  test('shows one pane at a time on a phone, with Back to the list', async ({ page, request }) => {
    const thread = newThreadId('cor-1848-phone');
    await runToEnd(request, 'demo:assistant', thread, 'A chat on a phone');
    await resizeAndSettle(page, { width: 375, height: 800 });

    await page.goto(`/chats/${thread}`);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('A chat on a phone');
    await expect(page.getByRole('region', { name: 'Chats' })).toHaveCount(0);

    // On a phone the breadcrumb's "Chat" is the way back to the list.
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Chat' })
      .click();

    await expect(page).toHaveURL(/\/chats$/);
    await expect(page.getByRole('region', { name: 'Chats' })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
});

test.describe('the C shortcut', () => {
  test('starts a new chat from any page, and leaves a C typed into a field alone', async ({
    page,
  }) => {
    await page.goto('/agents');
    await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible();
    await page.keyboard.press('c');
    await expect(page).toHaveURL(/\/chats\/new$/);

    await composer(page).pressSequentially('c');
    await expect(composer(page)).toHaveValue('c');
    await expect(page).toHaveURL(/\/chats\/new$/);
  });

  test('is listed in the shortcut map', async ({ page }) => {
    await page.goto('/agents');
    await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible();
    await page.keyboard.press('?');

    const map = page.getByRole('dialog');
    await expect(map).toContainText('New chat');
  });
});
