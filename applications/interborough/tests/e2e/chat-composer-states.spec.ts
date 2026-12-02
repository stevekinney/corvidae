/**
 * The composer and file states the Composer, Content and PhoneComposer boards draw, captured for
 * the design review (COR-2724): a run in progress with the follow-up placeholder (Composer C4), a
 * chat reopened with its unsent draft restored (C7), a list of files with an upload under way, a
 * retryable failure and an unsupported file (C6, P2), and a broken image in a message, with an
 * image-only message after it (Content X5). A state the sample world does not hold is made by
 * answering the Bureau's own operations, as `chat-states.spec.ts` does.
 */
import type { Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { messagesOf, threadOf } from '../../fixtures/chat-states.ts';
import { UPLOAD_CHUNK_BYTES } from '../../src/lib/bureau-assets.ts';
import { connectProviderWithModels, openStatesChat } from './chat-states-support.ts';
import { captureForDesignReviewWithPhone } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { IMAGE_ECHO_AGENT_NAME } from './echo-agent.ts';
import { expect, loggedFailedResponse, test } from './fixtures.ts';

const SOURCE = 'chat-composer-states.spec.ts';

const composerBox = (page: Page) => page.getByRole('textbox', { name: /^Message/ });

test.describe('the composer on a chat the sample world holds', () => {
  test.use({ baseURL: E2E_SHOWCASE_URL });

  test('a run in progress keeps the composer live, with Stop and the follow-up placeholder (C4)', async ({
    page,
    request,
  }) => {
    await connectProviderWithModels(page);
    // A chat whose run is going: the Bureau says it is running, and the page's attach to the thread
    // is answered with a run that has started and never ends, as a live run's stream is held open.
    const thread = threadOf('workflow-created');
    const history = messagesOf('workflow-created');
    await page.addInitScript(
      ({ threadId, messages }) => {
        const original = window.fetch.bind(window);
        const holding = async (
          input: Parameters<typeof fetch>[0],
          init?: Parameters<typeof fetch>[1],
        ): Promise<Response> => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!url.includes(`/ag-ui/threads/${threadId}/run`)) return original(input, init);
          const encoder = new TextEncoder();
          return new Response(
            new ReadableStream({
              start(controller) {
                // The run starts and the thread's messages arrive, so the chat finishes loading;
                // only the end of the run is held back.
                for (const frame of [
                  { type: 'RUN_STARTED', threadId, runId: 'held-run' },
                  { type: 'MESSAGES_SNAPSHOT', messages },
                ]) {
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
                }
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        };
        window.fetch = Object.assign(holding, { preconnect: window.fetch.preconnect });
      },
      { threadId: thread, messages: history },
    );
    await openStatesChat(page, request, 'workflow-created', undefined, { activity: 'running' });

    await expect(page.getByRole('button', { name: 'Stop generating' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^Message/ })).toHaveAttribute(
      'placeholder',
      'Add another follow-up…',
    );
    await captureForDesignReviewWithPhone(page, {
      route: '/chats/:chat',
      state: 'run in progress with the follow-up placeholder',
      source: SOURCE,
    });
  });

  test('a chat reopened with an unsent draft says when it was written, with Discard draft (C7)', async ({
    page,
    request,
  }) => {
    await connectProviderWithModels(page);
    await openStatesChat(page, request, 'workflow-created');
    await composerBox(page).fill('Draft a note to the carrier about order 4471');

    await page.reload();

    const drawer = page.locator('[data-chat-composer-drawer="draft-restored"]');
    await expect(drawer).toContainText('Restored your unsent draft from');
    await expect(drawer.getByRole('button', { name: 'Discard draft' })).toBeVisible();
    await expect(composerBox(page)).toHaveValue('Draft a note to the carrier about order 4471');
    await captureForDesignReviewWithPhone(page, {
      route: '/chats/:chat',
      state: 'reopened with a restored draft',
      source: SOURCE,
    });
  });

  test('an image that does not load keeps its place and says so, as an image-only message does too (X5)', async ({
    page,
    request,
    pageErrors,
  }) => {
    // The two files the page is told of are not served, which is what makes the image break.
    for (const asset of ['missing-receipt', 'missing-photo']) {
      pageErrors.expectEvery({
        pattern: loggedFailedResponse(404, new RegExp(`/bureau/assets/${asset}/content`)),
        reason: 'the spec answers the file with a 404 so the image does not load',
      });
    }
    await connectProviderWithModels(page);
    await openStatesChat(page, request, 'workflow-created');
    const thread = threadOf('workflow-created');
    const missing = (id: string) => ({
      type: 'image',
      source: { type: 'file', value: id, provider: 'bureau', mimeType: 'image/png' },
    });
    await page.route(`**/ag-ui/threads/${thread}/messages`, (route) =>
      route.fulfill({
        json: {
          threadId: thread,
          messages: [
            {
              id: 'x5-1',
              role: 'user',
              content: [{ type: 'text', text: 'Here is the receipt.' }, missing('missing-receipt')],
            },
            { id: 'x5-2', role: 'user', content: [missing('missing-photo')] },
            { id: 'x5-3', role: 'assistant', content: 'I could not open either file.' },
          ],
        },
      }),
    );
    await page.route('**/bureau/assets/**', (route) => route.fulfill({ status: 404, body: '' }));
    await page.reload();

    const failed = page.locator('.message-attachment[data-unavailable]');
    await expect(failed).toHaveCount(2);
    await expect(failed.first()).toContainText("didn't load");
    await expect(failed.first().getByRole('button', { name: /^Retry loading/ })).toBeVisible();
    await captureForDesignReviewWithPhone(page, {
      route: '/chats/:chat',
      state: 'images that did not load, one image-only message',
      source: SOURCE,
    });
  });
});

test.describe('files in a new chat’s composer', () => {
  test('an upload under way, a failure that can be retried and a file that is not taken (C6, P2)', async ({
    page,
    pageErrors,
  }) => {
    // The small file's upload is cut on purpose, which is the failure that can be retried.
    const reason = 'the spec cuts the small file’s upload request so it fails and can be retried';
    // The files are added again whenever the page remounts for a narrower width, so the cut repeats.
    pageErrors.expectEvery({
      pattern: /^request failed: POST \S+\/jsonrpc \(net::ERR_FAILED\)$/,
      reason,
    });
    pageErrors.expectEvery({
      pattern: /^console error: Failed to load resource: net::ERR_FAILED \(\S+\/jsonrpc:0\)$/,
      reason,
    });
    await resizeAndSettle(page, { width: 1280, height: 900 });
    // Told apart by size: the big file uploads (its second chunk never answers, so it rests at a
    // third), the small one cannot reach the Bureau, and the Bureau answers nothing else.
    const BIG = UPLOAD_CHUNK_BYTES * 3;
    const SMALL = 200;
    const sizes = new Map<string, number>();
    await page.route('**/jsonrpc', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        method?: string;
        id?: unknown;
        params?: { declaredByteLength?: number; uploadId?: string };
      };
      if (body.method === 'bureau.assets.uploads.create') {
        const size = body.params?.declaredByteLength ?? 0;
        if (size === SMALL) {
          await route.abort('failed');
          return;
        }
        const uploadId = `upload-${size}-${sizes.size}`;
        sizes.set(uploadId, 0);
        await route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: { uploadId } } });
        return;
      }
      if (body.method === 'bureau.assets.uploads.append') {
        // Each upload's first chunk is taken, so its ring reads a third; the next is never answered.
        const uploadId = body.params?.uploadId ?? '';
        const calls = (sizes.get(uploadId) ?? 0) + 1;
        sizes.set(uploadId, calls);
        if (calls === 1) {
          await route.fulfill({ json: { jsonrpc: '2.0', id: body.id, result: {} } });
        }
        return;
      }
      await route.fallback();
    });
    await page.goto(`/chats/new?agent=${IMAGE_ECHO_AGENT_NAME}`);
    await expect(page.locator('[data-view="chat"]')).toHaveAttribute('data-state', 'ready');

    // The page remounts when the width drops to the stacked layout and loses its files, so the
    // files are added again at each width, after the viewport is set.
    const addFiles = async (shown: Page): Promise<void> => {
      const files = shown.locator('.chat-attachment-preview');
      if ((await files.count()) !== 3) {
        await shown.locator('input[type="file"]').setInputFiles([
          {
            name: 'quarterly-report-final-v2.png',
            mimeType: 'image/png',
            buffer: Buffer.alloc(BIG),
          },
          { name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.alloc(SMALL) },
          { name: 'installer.exe', mimeType: 'application/x-msdownload', buffer: Buffer.alloc(64) },
        ]);
      }
      await expect(files).toHaveCount(3);
      await expect(files.nth(1)).toHaveAttribute('data-state', 'error');
      await expect(files.nth(2)).toHaveAttribute('data-state', 'error');
      await expect(shown.locator('.chat-input-attachment-reason')).toBeVisible();
      await expect(shown.locator('[data-chat-send]')).toBeDisabled();
    };
    await addFiles(page);
    await captureForDesignReviewWithPhone(page, {
      route: '/chats/new',
      state: 'files uploading, failed and not taken',
      source: SOURCE,
      ready: addFiles,
    });
  });
});
