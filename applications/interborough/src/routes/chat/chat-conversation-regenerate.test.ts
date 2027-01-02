/**
 * COR-3742 — what the page shows from a press of Regenerate until the new answer is there: one line
 * through an ordinary read, the way to load the answer only once that read is slow or failed, and
 * the focus somewhere the person can go on from when the button they pressed goes.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { AGENT, bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';

const { action, failed, reading, readAgain, readingAgain, running, unread } =
  CHAT_COPY.regeneration;
const OLD = 'First answer';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  restore?.();
  restore = undefined;
});

/** A chat whose last answer can be written again, with its reads and the Bureau's answer held. */
async function open() {
  jest.useFakeTimers();
  const state = {
    /** What the Bureau does with the request, once it is asked. */
    regenerate: 'writes' as 'writes' | 'refuses' | 'is slow',
    /** What becomes of the reads of the thread made after that. */
    reads: 'answer' as 'answer' | 'hang' | 'fail',
    written: 0,
  };
  restore = bureau(
    {
      'bureau.contexts.get': () => CONTEXT,
      'bureau.contexts.regenerate': () => {
        if (state.regenerate === 'refuses') {
          throw new StubFault('Unavailable', 503, 'The Bureau could not regenerate.');
        }
        state.written += 1;
        if (state.regenerate === 'is slow') return new Promise(() => {});
        return { contextId: 'session-1', messageId: 'a1' };
      },
      'bureau.tasks.list': () => ({ tasks: [], nextPageToken: null }),
      'bureau.agents.list': () => ({ agents: [AGENT] }),
    },
    (url) => {
      if (url.endsWith('/messages')) {
        if (state.written > 0 && state.reads === 'hang') return new Promise<Response>(() => {});
        if (state.written > 0 && state.reads === 'fail') return new Response(null, { status: 500 });
        return Response.json({
          threadId: 'session-1',
          messages: [
            { id: 'u1', role: 'user', content: 'First question' },
            {
              id: 'a1',
              role: 'assistant',
              content: state.written === 0 ? OLD : `Answer ${String(state.written + 1)}`,
            },
          ],
        });
      }
      if (url.includes('/threads/')) {
        return new Response(
          `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return undefined;
    },
  ).restore;
  landAt('/chats/session-1');
  const { container } = render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
    },
  } as never);
  const text = () => container.textContent ?? '';
  const row = () => container.querySelector<HTMLButtonElement>('.chat-message-regenerate-button')!;
  /** The button of the sentence under the answer. */
  const inAlert = () =>
    container.querySelector<HTMLButtonElement>('.chat-message-status [role="alert"] button');
  await until(() => {
    expect(text()).toContain(OLD);
    expect(row()).not.toBeNull();
  });
  /** Everything the page said of the answer, each once, in order. */
  const said: string[] = [];
  const note = () => {
    const words = container
      .querySelector('.chat-message-status [role="alert"]')
      ?.textContent?.replaceAll(/\s+/gu, ' ')
      .trim();
    if (words !== undefined && said.at(-1) !== words) said.push(words);
  };
  new MutationObserver(note).observe(container, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  const press = async (button: HTMLElement) => {
    button.focus();
    await fireEvent.click(button);
  };
  return { state, text, row, inAlert, said, press };
}

describe('Regenerate', () => {
  test('says one thing through an ordinary read, and offers nothing to press', async () => {
    const { text, row, said, press } = await open();
    await press(row());
    await until(() => expect(text()).toContain('Answer 2'));
    await settle();
    expect(said).toEqual([running]);
    expect(document.activeElement).toBe(row());
  });

  test('offers to load the new answer once its read is slow, and only then', async () => {
    const { state, text, row, inAlert, said, press } = await open();
    state.reads = 'hang';
    await press(row());
    await settle();
    jest.advanceTimersByTime(900);
    await settle();
    expect(said).toEqual([running]);

    jest.advanceTimersByTime(100);
    await until(() => expect(text()).toContain(reading));
    expect(inAlert()?.textContent).toContain(readAgain);
    expect(text()).toContain(OLD);
    expect(state.written).toBe(1);
  });

  test('asks for nothing more when the row is pressed while it says the answer is being written', async () => {
    const { state, row, said, press } = await open();
    state.reads = 'hang';
    await press(row());
    await settle();
    await press(row());
    await settle();
    expect(state.written).toBe(1);
    expect(said).toEqual([running]);
  });

  test.each(['slow', 'failed'] as const)(
    'writes another answer when the row is pressed after the read was %s',
    async (how) => {
      const { state, text, row, press } = await open();
      state.reads = how === 'slow' ? 'hang' : 'fail';
      await press(row());
      await settle();
      jest.advanceTimersByTime(1000);
      await until(() => expect(text()).toContain(how === 'slow' ? reading : unread));
      state.reads = 'answer';
      await press(row());
      await until(() => expect(text()).toContain('Answer 3'));
      expect(state.written).toBe(2);
    },
  );
});

describe('Load it again', () => {
  test('says that it is trying again, once, and keeps its button and its focus', async () => {
    const { state, text, row, inAlert, said, press } = await open();
    state.reads = 'hang';
    await press(row());
    await settle();
    jest.advanceTimersByTime(1000);
    await until(() => expect(text()).toContain(reading));
    const button = inAlert()!;
    await press(button);
    await until(() => expect(text()).toContain(readingAgain));
    await press(button);
    await settle();
    expect(inAlert()).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(said).toEqual([running, `${reading} ${readAgain}`, `${readingAgain} ${readAgain}`]);
    expect(state.written).toBe(1);
  });

  test('loads an answer whose read failed without writing another, and leaves the focus on the row', async () => {
    const { state, text, row, inAlert, press } = await open();
    state.reads = 'fail';
    await press(row());
    await until(() => expect(text()).toContain(unread));
    expect(text()).toContain(OLD);
    state.reads = 'answer';
    await press(inAlert()!);
    await until(() => expect(text()).toContain('Answer 2'));
    await until(() => expect(inAlert()).toBeNull());
    expect(state.written).toBe(1);
    expect(document.activeElement).toBe(row());
  });
});

test('the focus goes to the row’s Regenerate when that of the failure is pressed', async () => {
  const { state, text, row, inAlert, press } = await open();
  state.regenerate = 'refuses';
  await press(row());
  await until(() => expect(text()).toContain(failed));
  expect(inAlert()?.textContent).toContain(action);
  state.regenerate = 'is slow';
  await press(inAlert()!);
  await until(() => expect(text()).toContain(running));
  await settle();
  expect(document.activeElement).toBe(row());
});
