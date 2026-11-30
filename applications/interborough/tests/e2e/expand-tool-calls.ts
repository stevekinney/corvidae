import type { Page } from '@playwright/test';

/**
 * Opens every closed group of tool calls on the page (COR-2723). Chat draws a turn's steps under one
 * header and opens it on a failure, a denial or a link to what a call made, so a step in any other
 * group is drawn only once its header is chosen, as a person does. The groups are drawn when the
 * thread has been read, so this waits for the first header before it opens what is closed.
 */
export async function expandToolCalls(page: Page): Promise<void> {
  const headers = page.locator('.chat-tool-call-toggle');
  // A chat with no tool call has no header to wait for: it has nothing to open.
  const drawn = await headers
    .first()
    .waitFor({ state: 'attached', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!drawn) return;
  const closed = page.locator('.chat-tool-call-toggle[aria-expanded="false"]');
  for (let remaining = await closed.count(); remaining > 0; remaining -= 1) {
    await closed.first().click();
  }
}
