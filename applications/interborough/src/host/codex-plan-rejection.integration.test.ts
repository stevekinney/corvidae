/**
 * COR-3257: what a ChatGPT sign-in's failure stops, over the real host. Only a rejected sign-in
 * stops the next Codex turn on the plan; a direct ChatGPT chat stops after any failure. The plan's
 * endpoint and the issuer are fakes, and Codex is the fake App Server the host starts itself.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startCodexChatHost } from '~/tests/e2e/codex-chat-host.ts';

import { sendMessage } from './e2e-chat-host-times.test-support.ts';

const NO_BUILD = join(tmpdir(), 'interborough-no-build');

/** How the plan's endpoint answers the next response request. */
type Answer = 'ok' | 'drop' | 400 | 401 | 429 | 500;

const closers: Array<() => unknown> = [];
let earlier: Promise<unknown> = Promise.resolve();

/**
 * Runs `body` over a new home as this file loads, after the scenarios before it, and returns the
 * test that reports how it ended: a host starts processes, so none boots on a test's own clock.
 */
function scenario(body: (home: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const ended = earlier
    .then(async () => {
      try {
        await body(await setup());
      } finally {
        for (const close of closers.splice(0)) await close();
      }
    })
    .then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
  earlier = ended;
  return async () => {
    const failed = await ended;
    if (failed !== undefined) throw failed.error;
  };
}

function answerWith(answer: Answer): Response {
  const headers = { 'content-type': 'text/event-stream' };
  if (answer === 'drop') {
    return new Response(
      new ReadableStream({ start: (controller) => controller.error(new Error('dropped')) }),
      { headers },
    );
  }
  if (answer !== 'ok') {
    const code = answer === 429 ? 'subscription_sharing_usage_limit_exceeded' : 'refused';
    return Response.json({ error: { code, message: 'refused' } }, { status: answer });
  }
  const item = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'Hello', annotations: [] }],
  };
  const events = [
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'response-1',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers },
  );
}

/** A host signed in to the plan, with a saved key beside it that nothing may move to. */
async function setup() {
  let answer: Answer = 'ok';
  let responses = 0;
  const endpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      if (new URL(request.url).pathname.endsWith('/models'))
        return Response.json({
          models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
        });
      responses += 1;
      return answerWith(answer);
    },
  });
  closers.push(() => endpoint.stop(true));
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  async function signIn(url: URL): Promise<void> {
    const started = await fetch(new URL('/host/chatgpt/sign-in', url), { method: 'POST' });
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const authorization = new URL(authorizationUrl);
    const redirect = new URL(authorization.searchParams.get('redirect_uri') ?? '');
    const query = issuer.authorize(authorization);
    await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    // Completed, not only signed in: by then the host has applied the change.
    await waitUntil(
      async () => {
        const status = await planStatus(url);
        return status.signedIn && status.attempt?.outcome === 'completed';
      },
      { message: 'the plan sign-in' },
    );
  }
  async function planStatus(url: URL) {
    const status = await fetch(new URL('/host/chatgpt', url));
    return (await status.json()) as { signedIn: boolean; attempt?: { outcome: string } };
  }
  const host = await startCodexChatHost(NO_BUILD, false, {
    options: {
      issuerFetch: issuer.fetch,
      planBaseURL: `http://127.0.0.1:${endpoint.port}/v1`,
      now: () => Date.now(),
      wait: () => Promise.resolve(),
    },
    signIn,
  });
  closers.unshift(() => host.close());
  let thread = 0;

  /** One direct ChatGPT chat, answered by the plan's endpoint as `next` says. */
  async function chat(next: Answer = 'ok') {
    answer = next;
    const conversation = new Conversation();
    conversation.appendUserMessage('Hi');
    const generate = host.generateFor({ provider: 'chatgpt', model: 'gpt-5' });
    return generate({ conversation, step: 0, toolbox: createToolbox([]) });
  }

  /** One Codex turn: how it ended and what each process started for it was lent. */
  async function codex(content = 'hello') {
    thread += 1;
    await host.forgetLent();
    const events = (await sendMessage(host, 'codex-chat-proof', `thread-${thread}`, content)) as {
      type: string;
      message?: string;
    }[];
    const last = events.at(-1);
    return { ended: last?.type, message: last?.message, lent: await host.lentSince() };
  }

  /** A chat after a failure, as `main` has it: refused, with nothing sent. */
  async function expectChatStopped() {
    const sent = responses;
    expect(await rejectionOf(chat())).toMatchObject({
      name: 'ChatgptEligibilityError',
      explanation: 'selection',
    });
    expect(responses).toBe(sent);
  }

  async function expectBothStopped() {
    const turn = await codex();
    expect(turn.ended).toBe('RUN_ERROR');
    // The saved key is not moved to.
    expect(turn.lent).not.toContain('key');
    await expectChatStopped();
    const status = await planStatus(host.url);
    expect(status.signedIn).toBe(false);
  }

  async function expectCodexRuns() {
    const turn = await codex();
    expect(turn.ended).toBe('RUN_FINISHED');
    expect(turn.lent).toContain('plan');
    expect(turn.lent).not.toContain('key');
  }

  return { host, signIn, chat, codex, expectChatStopped, expectBothStopped, expectCodexRuns };
}

describe('a failure of a direct ChatGPT chat that is no rejected sign-in', () => {
  const failures: [string, Answer][] = [
    ['a dropped connection', 'drop'],
    ['a refusal', 400],
    ['a usage limit', 429],
    ['a server error', 500],
  ];

  for (const [failure, answer] of failures) {
    test(
      `after ${failure}, Codex runs on the plan and the next chat is refused`,
      scenario(async (home) => {
        await rejectionOf(home.chat(answer));

        await home.expectChatStopped();
        await home.expectCodexRuns();
        // Running Codex did not give the chats their plan back.
        await home.expectChatStopped();
        await home.host.restart();
        await home.expectCodexRuns();
        await home.expectChatStopped();
      }),
    );
  }
});

describe('a Codex daemon that cannot start', () => {
  test(
    'says so, stops nothing, and the next message runs',
    scenario(async (home) => {
      await home.host.refuseNextDaemonCommand();
      const refused = await home.codex();
      expect(refused.ended).toBe('RUN_ERROR');
      expect(refused.message).toContain('The pinned Codex daemon could not');

      await home.expectCodexRuns();
      await home.chat();
    }),
  );
});

describe('a rejected ChatGPT sign-in', () => {
  test(
    'in a chat stops chats and Codex until the person signs in again, restart included',
    scenario(async (home) => {
      await home.expectCodexRuns();
      await rejectionOf(home.chat(401));

      await home.expectBothStopped();
      await home.host.restart();
      await home.expectBothStopped();

      await home.signIn(home.host.url);
      await home.chat();
      await home.expectCodexRuns();
    }),
  );

  test(
    'in Codex stops chats and Codex until the person signs in again, restart included',
    scenario(async (home) => {
      await home.chat();
      const rejected = await home.codex('unauthorized');
      expect(rejected.ended).toBe('RUN_ERROR');

      await home.expectBothStopped();
      await home.host.restart();
      await home.expectBothStopped();

      await home.signIn(home.host.url);
      await home.chat();
      await home.expectCodexRuns();
    }),
  );

  test(
    'after a failure that had already stopped the chats, still stops Codex',
    scenario(async (home) => {
      await rejectionOf(home.chat(400));
      const rejected = await home.codex('unauthorized');
      expect(rejected.ended).toBe('RUN_ERROR');

      await home.expectBothStopped();
    }),
  );
});
