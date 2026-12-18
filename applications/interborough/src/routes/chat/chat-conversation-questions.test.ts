/**
 * The conversation page, a run that waits on a question (COR-1857): the question is drawn in the
 * control its answer schema asks for and answered there, the number keys pick a choice, and a
 * question without a schema is answered in the composer.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';

import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { setAnswerUndoMilliseconds } from '~/src/lib/answer-undo.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import {
  bureau,
  composerEditorOf,
  composerPlaceholderOf,
  CONTEXT,
  landAt,
  loadedComposer,
  typeInComposer,
} from '~/src/lib/route-component.test-support.ts';
import { shortcuts } from '~/src/lib/shortcuts.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
let restoreWindow: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
  restoreWindow?.();
  restoreWindow = undefined;
  if (jest.isFakeTimers()) {
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

function ask(answer: unknown) {
  return {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment should the release go to?',
    ...(answer === undefined
      ? {}
      : {
          responseSchema: {
            type: 'object',
            properties: { decision: { enum: ['approve', 'deny', 'reject'] }, answer },
            required: ['decision'],
          },
        }),
  };
}

type Body = {
  messages: unknown[];
  resume?: Array<{ interruptId: string; status: string; payload: unknown }>;
};

/** A Bureau whose first run parks on `wait` and whose second finishes; `calls` has what it was asked. */
function serve(
  wait: unknown,
  more: Record<string, () => unknown> = {},
  beforeWait: readonly unknown[] = [],
) {
  const bodies: Body[] = [];
  const served = bureau({ 'bureau.contexts.get': () => CONTEXT, ...more }, (url, init) => {
    if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
    if (url.includes('/threads/')) {
      return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
    }
    if (!url.includes('/agents/')) return undefined;
    bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
    const first = bodies.length === 1;
    return sse([
      { type: 'RUN_STARTED', threadId: 'session-1', runId: `run-${bodies.length}` },
      ...(first ? beforeWait : []),
      {
        type: 'RUN_FINISHED',
        threadId: 'session-1',
        runId: `run-${bodies.length}`,
        outcome: first ? { type: 'interrupt', interrupts: [wait] } : { type: 'success' },
      },
    ]);
  });
  restore = served.restore;
  return { bodies, calls: served.calls };
}

async function open() {
  landAt('/chats/session-1');
  const view = render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
    },
  } as never);
  await view.findByText('Plan the week');
  const box = await loadedComposer(view.container);
  await replaceTextIn(box, 'Ship it');
  await fireEvent.keyDown(box, { key: 'Enter' });
  return view;
}

/** Presses `key` where the chat route is on screen, as the shell's key listener would. */
function press(key: string): boolean {
  return shortcuts.handleKey(
    { key, metaKey: false, ctrlKey: false, altKey: false, editable: false },
    { routePattern: '/chats/:chat', regions: [] },
    0,
  );
}

const CHOICES = { type: 'string', enum: ['staging', 'production'] };

describe('the composer while a question waits', () => {
  test('is in answer mode: the placeholder says to choose above or type your own, and Answer replaces Send', async () => {
    serve(ask(CHOICES));
    const { findByRole, container } = await open();
    await findByRole('radio', { name: 'production' });

    await waitFor(() =>
      expect(composerPlaceholderOf(container)).toBe('Choose an answer above, or type your own…'),
    );
    expect(container.querySelector('button[aria-label="Answer"]')?.textContent).toContain('Answer');
    expect(container.querySelector('button[aria-label="Send message"]')).toBeNull();
  });

  test('says only Answer for a question with no choices to pick, which the composer answers', async () => {
    serve(ask(undefined));
    const { findByText, container } = await open();
    await findByText('Which environment should the release go to?');

    await waitFor(() => expect(composerPlaceholderOf(container)).toBe('Answer'));
    expect(container.querySelector('button[aria-label="Answer"]')).not.toBeNull();
  });
});

describe('the text before a question that waits', () => {
  // The question is drawn by this page after the messages, from the run's interrupt: the parked
  // `RequestHumanInput` call carries no pending action in the transcript, so the page says so.
  const BEFORE = [
    { type: 'TEXT_MESSAGE_START', messageId: 'preface', role: 'assistant' },
    {
      type: 'TEXT_MESSAGE_CONTENT',
      messageId: 'preface',
      delta: 'Before I ship it I need one answer.',
    },
    { type: 'TEXT_MESSAGE_END', messageId: 'preface' },
    { type: 'TOOL_CALL_START', toolCallId: 'call-ask', toolCallName: 'requestHumanInput' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'call-ask', delta: '{"signalName":"environment"}' },
    { type: 'TOOL_CALL_END', toolCallId: 'call-ask' },
    {
      type: 'TOOL_CALL_RESULT',
      messageId: 'result-ask',
      toolCallId: 'call-ask',
      content: '{"parked":true}',
      role: 'tool',
    },
  ];

  test('is the agent talking to the person: it keeps its time and is drawn as a message', async () => {
    serve(ask(CHOICES), {}, BEFORE);
    const { findByRole, container } = await open();
    await findByRole('radio', { name: 'production' });

    const wrapper = await waitFor(() => {
      const found = [...container.querySelectorAll('.chat-message-wrapper[data-narration]')].find(
        (candidate) => candidate.textContent?.includes('Before I ship it I need one answer.'),
      );
      if (found === undefined) throw new Error('the preface is not drawn yet');
      return found;
    });
    expect(wrapper.hasAttribute('data-asking')).toBe(true);
    expect(wrapper.querySelector('.chat-message-line time')).not.toBeNull();
  });

  test('is bare narration once the question is answered', async () => {
    serve(ask(CHOICES), {}, BEFORE);
    const { findByRole, container } = await open();
    await fireEvent.click(await findByRole('radio', { name: 'production' }));

    await waitFor(() => {
      const found = [...container.querySelectorAll('.chat-message-wrapper[data-narration]')].find(
        (candidate) => candidate.textContent?.includes('Before I ship it I need one answer.'),
      );
      expect(found?.hasAttribute('data-asking')).toBe(false);
    });
  });
});

describe('a question with choices', () => {
  test('draws them as radio cards under the question, and the one pressed is the answer', async () => {
    const { bodies } = serve(ask(CHOICES));
    const { findByText, findByRole, queryByText } = await open();

    expect(await findByText('Which environment should the release go to?')).not.toBeNull();
    await fireEvent.click(await findByRole('radio', { name: 'production' }));

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.messages).toEqual([]);
    expect(bodies[1]?.resume).toEqual([
      {
        interruptId: 'human-wait:native-1:environment:0',
        status: 'resolved',
        payload: { decision: 'approve', answer: 'production' },
      },
    ]);
    await waitFor(() =>
      expect(
        queryByText('Which environment should the release go to?')?.textContent ?? null,
      ).toBeNull(),
    );
  });

  test('is picked with its number key, and a number with no choice does nothing', async () => {
    const { bodies } = serve(ask(CHOICES));
    const { findByRole, findByText } = await open();
    await findByRole('radio', { name: 'staging' });
    expect(await findByText('Press 1 to 2 to pick a choice.')).not.toBeNull();

    expect(press('9')).toBe(true);
    expect(bodies).toHaveLength(1);
    expect(press('1')).toBe(true);

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.resume?.[0]?.payload).toEqual({ decision: 'approve', answer: 'staging' });
  });

  test('registers 1 to 9 for the chat route only, and takes them away when the page goes', async () => {
    serve(ask(CHOICES));
    const { unmount, findByRole } = await open();
    await findByRole('radio', { name: 'staging' });

    const registered = () =>
      shortcuts
        .entries()
        .filter((entry) => entry.group === 'Chat')
        .map((entry) => ({ keys: entry.keys, scope: entry.scope }));
    expect(registered()).toEqual(
      Array.from({ length: 9 }, (_, index) => ({
        keys: [String(index + 1)],
        scope: { route: '/chats/:chat' },
      })),
    );

    unmount();

    expect(registered()).toEqual([]);
  });
});

describe('where Chat places a question (COR-2724)', () => {
  const asked = (container: HTMLElement) =>
    [...container.querySelectorAll('.weft-chat-question')].map((card) =>
      card.closest('.chat-host-question-dock') !== null
        ? 'dock'
        : card.closest('.chat-trailing') !== null
          ? 'transcript'
          : 'elsewhere',
    );

  test('a question with choices is shown once, in the composer’s place, and once in the transcript after Reply in chat', async () => {
    serve(ask(CHOICES));
    const { container, findByRole } = await open();
    await findByRole('radio', { name: 'production' });

    expect(asked(container)).toEqual(['dock']);
    await fireEvent.click(await findByRole('button', { name: 'Reply in chat' }));

    await waitFor(() => expect(asked(container)).toEqual(['transcript']));
    expect(container.querySelector('.chat-host-question-dock')).toBeNull();
  });

  test('a question answered in the composer is shown once, in the transcript', async () => {
    serve(ask(undefined));
    const { container, findByText } = await open();
    await findByText('Which environment should the release go to?');

    expect(asked(container)).toEqual(['transcript']);
  });

  test('is answered with the keyboard alone: a number key picks the choice and it goes to the run', async () => {
    const { bodies } = serve(ask(CHOICES));
    const { container, findByRole } = await open();
    await findByRole('radio', { name: 'staging' });

    expect(press('2')).toBe(true);

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.resume?.[0]?.payload).toEqual({ decision: 'approve', answer: 'production' });
    // Answered, the question is not drawn a second time in the dock.
    await waitFor(() =>
      expect(container.querySelector('.chat-host-question-dock')?.outerHTML ?? null).toBeNull(),
    );
  });
});

describe('a question whose answer is a form', () => {
  test('is answered with the object the form was filled in with', async () => {
    const { bodies } = serve(
      ask({
        type: 'object',
        properties: { region: { type: 'string', title: 'Region' } },
        required: ['region'],
      }),
    );
    const { container, findByLabelText } = await open();

    await fireEvent.input(await findByLabelText(/Region/), { target: { value: 'eu' } });
    const question = container.querySelector<HTMLElement>('.weft-chat-question')!;
    await fireEvent.click(within(question).getByRole('button', { name: /submit/i }));

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.resume?.[0]?.payload).toEqual({
      decision: 'approve',
      answer: { region: 'eu' },
    });
  });
});

describe('a question whose answer is a file', () => {
  test('uploads the file and answers with the asset it became', async () => {
    const { bodies, calls } = serve(
      ask({ type: 'string', contentMediaType: 'image/png', 'x-asset': true }),
      {
        'bureau.assets.uploads.create': () => ({ uploadId: 'upload-1' }),
        'bureau.assets.uploads.append': () => ({}),
        'bureau.assets.uploads.complete': () => ({ assetId: 'asset-42', mediaType: 'image/png' }),
      },
    );
    const { container } = await open();
    await waitFor(() => expect(container.querySelector('input[type="file"]')).not.toBeNull());
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'logo.png', { type: 'image/png' })],
      configurable: true,
    });
    await fireEvent.change(input);

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(calls.map((call) => call.method)).toContain('bureau.assets.uploads.complete');
    expect(bodies[1]?.resume?.[0]?.payload).toEqual({ decision: 'approve', answer: 'asset-42' });
  });
});

describe('a question with no schema', () => {
  test('is answered in the composer, and draws no field of its own', async () => {
    const { bodies } = serve(ask(undefined));
    const { container, findByText } = await open();

    expect(await findByText('Answer below')).not.toBeNull();
    expect(container.querySelector('.chat-question textarea')).toBeNull();
    const box = await typeInComposer(container, 'staging');
    await fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.resume?.[0]?.payload).toEqual({ decision: 'approve', answer: 'staging' });
  });
});

describe('a question in the transcript, answered with an Undo window', () => {
  const RELEASE_CHOICES = {
    anyOf: [{ enum: ['staging', 'production'] }, { type: 'string', maxLength: 500 }],
    'x-allowOther': true,
    'x-labels': { staging: 'Staging', production: 'Production' },
    'x-descriptions': {
      staging: 'Deploys to the staging site',
      production: 'Deploys to the live site',
    },
  };

  /** Moves the fake clock, then lets the promise continuations that follow settle. */
  async function elapse(milliseconds: number): Promise<void> {
    jest.advanceTimersByTime(milliseconds);
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  }

  test('is the last item of the transcript, with the payload’s own descriptions', async () => {
    serve(ask(RELEASE_CHOICES));
    const { container, findByRole, findByText } = await open();

    expect(await findByText('Deploys to the staging site')).not.toBeNull();
    expect(await findByText('Deploys to the live site')).not.toBeNull();
    await fireEvent.click(await findByRole('button', { name: 'Reply in chat' }));
    await waitFor(() =>
      expect(
        container.querySelector('.weft-chat-question')?.closest('.chat-timeline'),
      ).not.toBeNull(),
    );
    const question = container.querySelector('.weft-chat-question');
    expect(question?.closest('.chat-timeline')).not.toBeNull();
    // The card is after the last message, before the transcript's end sentinel.
    expect(question?.closest('.chat-trailing')?.nextElementSibling?.className).toContain(
      'chat-bottom-sentinel',
    );
    // The composer is where the person types an answer of their own: no field in the question.
    expect(container.querySelector('.chat-question-own')).toBeNull();
  });

  test('shows the choice selected with one inline Undo, and keeps the composer from taking a second answer', async () => {
    restoreWindow = setAnswerUndoMilliseconds(5000);
    const { bodies } = serve(ask(RELEASE_CHOICES));
    const { container, findByRole, getAllByRole } = await open();
    const staging = await findByRole('radio', { name: /Staging/ });
    jest.useFakeTimers();

    await fireEvent.click(staging);

    const line = container.querySelector('.chat-question-status');
    expect(line?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Answered Staging Undo (5s)');
    expect(line?.querySelector('.chat-question-status-text')?.textContent).toBe('Answered Staging');
    expect(staging.getAttribute('aria-checked')).toBe('true');
    expect(getAllByRole('button', { name: /Undo/ })).toHaveLength(1);
    // The editor is read-only: it keeps its text and focus but takes no typing.
    expect(composerEditorOf(container)?.getAttribute('contenteditable')).toBe('false');
    // The held answer owns this dock until Undo settles, so it cannot move into the transcript.
    const replyInChat = await findByRole('button', { name: 'Reply in chat' });
    expect(replyInChat).toBeDisabled();
    expect(replyInChat.getAttribute('title')).toBe(
      'Reply in chat is available after Undo expires.',
    );
    expect(staging.closest('[data-docked]')).not.toBeNull();
    // Nothing has gone to the run yet, and the number keys pick nothing more.
    expect(bodies).toHaveLength(1);
    expect(press('2')).toBe(true);
    await elapse(0);
    expect(bodies).toHaveLength(1);

    await fireEvent.click(getAllByRole('button', { name: /Undo/ })[0]!);
    await elapse(20000);
    expect(bodies).toHaveLength(1);
    expect(container.querySelector('.chat-question-status')).toBeNull();
    expect(composerEditorOf(container)?.getAttribute('contenteditable')).toBe('true');
  });

  test('sends the answer when the five seconds end', async () => {
    restoreWindow = setAnswerUndoMilliseconds(5000);
    const { bodies } = serve(ask(RELEASE_CHOICES));
    const { findByRole } = await open();
    const production = await findByRole('radio', { name: /Production/ });
    jest.useFakeTimers();

    await fireEvent.click(production);
    await elapse(4800);
    expect(bodies).toHaveLength(1);
    await elapse(300);
    jest.useRealTimers();

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]?.resume?.[0]?.payload).toEqual({ decision: 'approve', answer: 'production' });
  });
});
