/**
 * The conversation page's attachments, over a stubbed Bureau (COR-2724): a file upload that fails
 * keeps its place in the composer with a Retry while text remains sendable. Chat owns the rows;
 * this page owns the upload policy and the Bureau's words.
 */
import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import {
  AGENT,
  bureau,
  CONTEXT,
  landAt,
  loadedComposer,
} from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const MIB = 1024 * 1024;
const PICTURE_AGENT = {
  ...AGENT,
  media: {
    modalities: {
      text: { input: true, output: true },
      image: { input: true, output: false },
      document: { input: false, output: false },
      audio: { input: false, output: false },
      video: { input: false, output: false },
      file: { input: false, output: false },
    },
    mimeFamilies: ['text', 'image'],
    mediaLimits: [{ modality: 'image', maxBytes: 10 * MIB }],
  },
};

function serve(createUpload: () => unknown) {
  const served = bureau(
    {
      'bureau.agents.list': () => ({ agents: [PICTURE_AGENT] }),
      'bureau.agents.models': () => ({ selectable: false, models: [], default: null }),
      'bureau.contexts.get': () => ({ ...CONTEXT, configVersion: 1 }),
      'bureau.assets.uploads.create': createUpload,
      'bureau.assets.uploads.append': () => ({}),
      'bureau.assets.uploads.complete': () => ({ assetId: 'asset-7', mediaType: 'image/png' }),
    },
    (url) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return new Response(
          `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return undefined;
    },
  );
  restore = served.restore;
  landAt('/chats/session-1');
  return served;
}

describe('a file that does not upload', () => {
  test('keeps its place with a Retry while text sends without the failed file', async () => {
    let attempts = 0;
    serve(() => {
      attempts += 1;
      if (attempts === 1) throw new StubFault('Unavailable', 503, 'The Bureau is busy.');
      return { uploadId: 'upload-1' };
    });
    const view = render(QueryPage, {
      props: {
        page: ChatConversation,
        pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
        client: createQueryClient(),
      },
    } as never);
    await view.findByText('Plan the week');
    await loadedComposer(view.container);
    await waitFor(() => expect(view.container.querySelector('input[type="file"]')).not.toBeNull());

    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'logo.png', { type: 'image/png' })],
      configurable: true,
    });
    await fireEvent.change(input);

    const state = () =>
      view.container.querySelector('.chat-attachment-preview')?.getAttribute('data-state');
    await waitUntil(() => state() === 'error', { message: 'the upload to fail' });
    const composer = await loadedComposer(view.container);
    await replaceTextIn(composer, 'Keep the text I wrote.');
    const send = () => view.container.querySelector<HTMLButtonElement>('[data-chat-send]')!;
    expect(send().disabled).toBe(false);
    const retry = view.container.querySelector<HTMLButtonElement>(
      '.chat-input-attachment-reason button',
    );
    expect(retry?.getAttribute('aria-label')).toBe('Retry logo.png');
    expect(view.container.querySelector('.chat-input-attachment-remove')).not.toBeNull();

    await fireEvent.click(retry!);

    await waitUntil(() => state() === 'ready', { message: 'the retried upload to finish' });
    expect(attempts).toBe(2);
    expect(view.container.querySelector('.chat-input-attachment-reason')).toBeNull();
    expect(send().disabled).toBe(false);
  });
});
