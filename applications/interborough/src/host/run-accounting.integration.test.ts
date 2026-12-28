/**
 * COR-3643 — who a Codex run billed, over the real host of a one-person home, the only kind that runs
 * Codex (COR-3660): an agent that runs on Codex and one that delegates to it, first on the saved key
 * and then on the ChatGPT plan. Codex is the fake App Server.
 *
 * The host starts processes, so it runs at module scope, off the per-test clock, and each test reads
 * what was recorded.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';

import {
  createCodexHome,
  DELEGATE_AGENT,
  DIRECT_AGENT,
  withEmptyHome,
} from './codex-one-person.test-support.ts';

type Home = Awaited<ReturnType<typeof createCodexHome>>;

/** Chats once with `agent`, and gives the usage its person reads of the run. */
async function usageOf(home: Home, agent: string, threadId: string) {
  const { answer } = await home.chat(agent, threadId, 'hello');
  await answer;
  // Who an approved call's child billed is written after the call answers.
  await home.host().bureau.internals.taskRegistry.flush();
  let usage: Record<string, unknown> | undefined;
  await waitUntil(
    async () => {
      const { result } = await home.operation<{ tasks: any[] }>('member', 'bureau.tasks.list', {
        contextId: threadId,
      });
      // Newest first. The run that asked for the delegation is the chat's first; the answer to it is
      // a second run, which calls Codex no more.
      const task = result?.tasks.at(-1);
      usage = task?.status === 'completed' ? task.usage : undefined;
      return usage !== undefined;
    },
    { message: `the run of ${threadId}` },
  );
  return usage!;
}

/** Follows everything the Bureau announces while `body` runs. */
async function announcedDuring(home: Home, body: () => Promise<void>): Promise<string> {
  const { bureau, url } = home.host();
  const abort = new AbortController();
  const path = `/bureau/v1/subscriptions/bureau.events?bureauId=${encodeURIComponent(bureau.id)}`;
  const response = await fetch(new URL(path, url), {
    headers: { accept: 'text/event-stream' },
    signal: abort.signal,
  });
  if (response.status !== 200) throw new Error(`The events were refused: ${response.status}`);
  let text = '';
  const reading = (async () => {
    for await (const chunk of response.body!) text += new TextDecoder().decode(chunk);
  })().catch(() => undefined);
  await body();
  await waitUntil(() => text.includes('completed'), { message: 'the end of the run' });
  abort.abort();
  await reading;
  return text;
}

async function signIn(home: Home, issuer: Awaited<ReturnType<typeof createFakeIssuer>>) {
  const { text } = await home.request('member', 'POST', '/host/chatgpt/sign-in');
  const { authorizationUrl } = JSON.parse(text) as { authorizationUrl: string };
  const authorization = new URL(authorizationUrl);
  const redirect = new URL(authorization.searchParams.get('redirect_uri') ?? '');
  await fetch(`${redirect.origin}${redirect.pathname}?${issuer.authorize(authorization)}`);
  await waitUntil(
    async () => {
      const status = await home.request('member', 'GET', '/host/chatgpt');
      return JSON.parse(status.text).attempt?.outcome === 'completed';
    },
    { message: 'the plan sign-in' },
  );
  const models = await home.request('member', 'GET', '/host/codex/models');
  expect(models.text).toContain('codex/gpt-5');
}

const scene = await withEmptyHome(async () => {
  const home = await createCodexHome();
  const plan = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      Response.json({ models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }] }),
  });
  try {
    await home.setUp('one-person');
    const onKey = {
      direct: await usageOf(home, DIRECT_AGENT, 'key-direct'),
      delegated: await usageOf(home, DELEGATE_AGENT, 'key-delegated'),
    };
    await home.stop();
    // The agent keeps the key it was made on until a person moves it (COR-3265).
    await home.namePayer('plan');
    const issuer = await createFakeIssuer({ now: () => Date.now() });
    await home.start('one-person', {
      chatgptPlan: {
        issuerFetch: issuer.fetch,
        planBaseURL: `http://127.0.0.1:${plan.port}/v1`,
        now: () => Date.now(),
        wait: () => Promise.resolve(),
      },
    });
    await signIn(home, issuer);
    let direct: Record<string, unknown> = {};
    const announced = await announcedDuring(home, async () => {
      direct = await usageOf(home, DIRECT_AGENT, 'plan-direct');
    });
    const onPlan = { direct, delegated: await usageOf(home, DELEGATE_AGENT, 'plan-delegated') };
    return { onKey, onPlan, announced };
  } finally {
    await plan.stop(true);
    await home.dispose();
  }
});

test('an agent that runs on Codex bills the key it was started with, or the plan', () => {
  // Codex reports no counts and no price, so the run says both are missing.
  const unstated = { tokensUnstated: true, costIncomplete: true, costUsd: null, runtime: 'local' };
  expect(scene.onKey.direct).toMatchObject({ ...unstated, billing: ['api-key'] });
  // One person has nobody to hide the plan from.
  expect(scene.onPlan.direct).toMatchObject({ ...unstated, billing: ['plan'] });
});

test('an agent that delegates to Codex joins who the delegated turn billed', () => {
  // The agent's own scripted model states no usage, so who it bills is not known.
  const incomplete = { costIncomplete: true, tokensUnstated: true, runtime: 'local' };
  expect(scene.onKey.delegated).toMatchObject({ ...incomplete, billing: ['api-key', 'unknown'] });
  expect(scene.onPlan.delegated).toMatchObject({ ...incomplete, billing: ['plan', 'unknown'] });
});

test('nothing the Bureau announces of a run says who it billed', () => {
  expect(scene.announced).toContain('plan-direct');
  expect(scene.announced).not.toContain('"billing"');
});
