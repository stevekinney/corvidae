/** Real two-member chat sharing: one host, one durable store, and two distinct trusted credentials. */
import type { Browser, BrowserContext, Page } from '@playwright/test';

import { captureClock } from './capture-clock.ts';
import { captureForDesignReviewWithPhone } from './design-review-capture.ts';
import { E2E_CHAT_SHARING_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

const SOURCE = 'chat-sharing.spec.ts';
const OWNER_KEY = 'chat-owner-browser-key';
const READER_KEY = 'chat-reader-browser-key';
// Neither value is the browser credential subject or the trusted workspace actor ID.
const READER_OWNER = 'chat-sharing:reader';

/** One member's browser: in a capture it reads the time the sharing host's chats are held at. */
async function member(browser: Browser, key: string): Promise<BrowserContext> {
  const clock = captureClock();
  const context = await browser.newContext({
    baseURL: E2E_CHAT_SHARING_URL,
    extraHTTPHeaders: { 'x-api-key': key },
    reducedMotion: 'reduce',
    ...(clock === undefined ? {} : { timezoneId: clock.timeZone }),
  });
  if (clock !== undefined) await context.clock.setFixedTime(clock.now);
  return context;
}

async function share(owner: Page, decision: 'grant' | 'revoke'): Promise<void> {
  await owner.getByRole('button', { name: 'More actions' }).click();
  await owner.getByRole('menuitem', { name: 'Share chat' }).click();
  await owner.getByLabel('Workspace member').fill(READER_OWNER);
  await owner
    .getByRole('button', { name: decision === 'grant' ? 'Share read-only' : 'Revoke access' })
    .click();
}

async function expectReadOnly(reader: Page): Promise<void> {
  const notice = reader.locator('[data-chat-composer-status="read-only"]');
  const trigger = notice.getByRole('button', { name: 'Read only' });
  await expect(notice).toBeVisible();
  await trigger.focus();
  await expect(reader.locator('.chat-input-tooltip')).toHaveText(
    'Read access granted by Avery Owner',
  );
  await expect(reader.locator('button[data-chat-send]')).toHaveCount(0);
  await expect(reader.getByRole('button', { name: 'More actions' })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: /Branch|Regenerate|Reply details/ })).toHaveCount(
    0,
  );
}

async function expectSharedTranscript(page: Page): Promise<void> {
  const rows = page.locator('article[data-message-id]').filter({ hasText: 'shared chat evidence' });
  await expect(rows).toHaveCount(2);
  const assistantRow = page
    .locator("article[data-message-id][data-message-role='assistant']")
    .filter({ hasText: 'shared chat evidence' });
  await expect(assistantRow).toHaveCount(1);
  await expect(assistantRow.getByRole('link', { name: 'source' })).toHaveAttribute(
    'href',
    'https://example.com/evidence',
  );
}

test.describe('workspace chat sharing /chats/:chat /reviews', () => {
  test('an owner grants, revokes, reviews, and restores one former reader', async ({ browser }) => {
    const ownerContext = await member(browser, OWNER_KEY);
    const readerContext = await member(browser, READER_KEY);
    const owner = await ownerContext.newPage();
    const reader = await readerContext.newPage();
    try {
      await owner.goto('/chats/new?agent=echo-text');
      await expect(owner.getByTestId('new-chat-welcome')).toBeVisible();
      await owner
        .getByRole('textbox', { name: 'Message' })
        .fill('shared chat evidence [source](https://example.com/evidence)');
      await owner.locator('button[data-chat-send]').click();
      await expectSharedTranscript(owner);
      await expect
        .poll(
          () =>
            /^\/chats\/[^/]+$/.test(new URL(owner.url()).pathname) &&
            new URL(owner.url()).pathname !== '/chats/new',
        )
        .toBe(true);
      const contextId = new URL(owner.url()).pathname.split('/').at(-1);
      if (contextId === undefined || contextId === 'new')
        throw new Error('Expected an owned chat URL.');

      await owner.getByRole('button', { name: 'More actions' }).click();
      await owner.getByRole('menuitem', { name: 'Rename' }).click();
      const renameDialog = owner.getByRole('dialog', { name: 'Rename this chat' });
      await renameDialog.getByLabel('Title').fill('Shared chat evidence');
      await owner.getByRole('button', { name: 'Save' }).click();
      await expect(owner.getByTestId('chat-header')).toContainText('Shared chat evidence');

      await share(owner, 'grant');
      await captureForDesignReviewWithPhone(owner, {
        route: '/chats/:chat',
        state: 'owner sharing controls',
        source: SOURCE,
      });

      await reader.goto('/chats');
      await expect(reader.locator(`a[href="/chats/${contextId}"]`)).toBeVisible();
      await reader.goto(`/chats/${contextId}`);
      await expectSharedTranscript(reader);
      await expectReadOnly(reader);
      await captureForDesignReviewWithPhone(reader, {
        route: '/chats/:chat',
        state: 'active shared chat read-only',
        source: SOURCE,
      });

      await owner.goto(`/chats/${contextId}`);
      await share(owner, 'revoke');
      await owner.goto('/chats/new?agent=echo-text');
      await owner.getByRole('textbox', { name: 'Message' }).fill('unrelated private chat');
      await owner.locator('button[data-chat-send]').click();
      await expect
        .poll(
          () =>
            /^\/chats\/[^/]+$/.test(new URL(owner.url()).pathname) &&
            new URL(owner.url()).pathname !== '/chats/new',
        )
        .toBe(true);
      const unrelatedId = new URL(owner.url()).pathname.split('/').at(-1);
      if (unrelatedId === undefined || unrelatedId === 'new')
        throw new Error('Expected an unrelated private chat URL.');
      await reader.goto('/chats');
      await expect(reader.locator(`a[href="/chats/${contextId}"]`)).toHaveCount(0);
      await reader.goto(`/chats/${unrelatedId}`);
      await expect(reader.getByRole('button', { name: 'Request access' })).toHaveCount(0);
      await reader.goto(`/chats/${contextId}`);
      await expect(reader.getByRole('heading', { name: 'Chat access' })).toBeVisible();
      await expect(reader.getByText(contextId, { exact: true })).toHaveCount(0);
      await expect(reader.getByRole('button', { name: 'Request access' })).toBeVisible();
      await captureForDesignReviewWithPhone(reader, {
        route: '/chats/:chat',
        state: 'former reader requestable',
        source: SOURCE,
      });

      await reader.getByRole('button', { name: 'Request access' }).click();
      await expect(
        reader.getByText('Your access request is waiting for the chat owner.'),
      ).toBeVisible();
      await owner.goto('/reviews');
      await expect(owner.getByRole('region', { name: 'Chat access requests' })).toContainText(
        'Reader Member',
      );
      await expect(owner.getByRole('region', { name: 'Chat access requests' })).toContainText(
        'Shared chat evidence',
      );
      await expect(owner.getByText('Nothing waiting on you', { exact: true })).toHaveCount(0);
      const requestCopy = owner
        .getByRole('region', { name: 'Chat access requests' })
        .getByText(/Reader Member\s+requested access to chat Shared chat evidence\./);
      const grantAccess = owner.getByRole('button', { name: 'Grant access' });
      const { copy: copyBox, grant: grantBox } = await readBoxes(owner, {
        copy: requestCopy,
        grant: grantAccess,
      });
      expect(grantBox.x - (copyBox.x + copyBox.width)).toBeLessThanOrEqual(96);
      await captureForDesignReviewWithPhone(owner, {
        route: '/reviews',
        state: 'chat access request pending',
        source: SOURCE,
      });
      await owner.getByRole('button', { name: 'Grant access' }).click();

      await reader.reload();
      await expectSharedTranscript(reader);
      await expectReadOnly(reader);
      await captureForDesignReviewWithPhone(reader, {
        route: '/chats/:chat',
        state: 'restored shared chat read-only',
        source: SOURCE,
      });
    } finally {
      await ownerContext.close();
      await readerContext.close();
    }
  });
});
