/**
 * COR-3265: a message sent while a Codex turn that started on the key is going, after the person
 * signed in to ChatGPT, which leaves Codex on the plan and the agent unable to start. The chat keeps
 * its composer then, because the real host still hands the message to the turn, and still stops it.
 *
 * The hosts run at module scope, off the per-test clock, and each test reads what was recorded.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';

import {
  createCodexHome,
  DIRECT_AGENT,
  signInToPlan,
  withEmptyHome,
} from './codex-one-person.test-support.ts';

interface Task {
  readonly id: string;
  readonly contextId: string;
  readonly status: string;
  readonly usage: { readonly billing?: readonly string[] } | null;
}

const THREAD = 'going';
const MESSAGE = 'and one more thing';

/**
 * Starts one turn on the key, signs in, and then does one thing to the turn. The stand-in runs
 * `hold` until it is sent a message or stopped, and `approve-command` until a person decides.
 */
async function afterSignIn(prompt: 'hold' | 'approve-command', act: 'message' | 'stop') {
  const home = await createCodexHome();
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  const plan = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      Response.json({ models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }] }),
  });
  const task = async () => {
    const { result } = await home.operation<{ tasks: Task[] }>('member', 'bureau.tasks.list');
    return result?.tasks.find(({ contextId }) => contextId === THREAD);
  };
  try {
    await home.setUp('one-person');
    await home.stop();
    await home.start('one-person', {
      chatgptPlan: {
        issuerFetch: issuer.fetch,
        planBaseURL: `http://127.0.0.1:${plan.port}/v1`,
        now: () => Date.now(),
        wait: () => Promise.resolve(),
      },
    });
    await home.namePayer('api-key');
    const turn = home.send('member', DIRECT_AGENT, THREAD, prompt);
    // An answer left open ends with its host.
    turn.catch(() => undefined);
    await waitUntil(() => home.methods().includes('turn/start'), { message: 'the turn to start' });
    const review = prompt === 'hold' ? undefined : await home.pendingReview(THREAD);

    await signInToPlan(home, issuer);
    let problem: string | undefined;
    await waitUntil(
      async () => {
        const { result } = await home.operation<{ problem: { code: string } | null }>(
          'member',
          'bureau.agents.definitions.get',
          { id: DIRECT_AGENT },
        );
        problem = result?.problem?.code;
        return problem !== undefined;
      },
      { message: 'the agent to be unable to start' },
    );
    const started = await home.send('member', DIRECT_AGENT, 'another', 'hello');

    let answer: unknown;
    if (act === 'stop') {
      const going = await task();
      const path = `/bureau/ag-ui/runs/${encodeURIComponent(going?.id ?? '')}/cancel`;
      const stopped = await home.request('member', 'POST', path);
      answer = stopped.status;
    } else {
      const sent = await home.operation<{ outcome: string }>('member', 'bureau.contexts.input', {
        contextId: THREAD,
        input: { id: 'input-1', payload: MESSAGE },
      });
      answer = sent.result?.outcome ?? sent.error;
      await waitUntil(() => home.methods().includes('turn/steer'), {
        message: 'the message to reach Codex',
      });
      if (review !== undefined) await home.approve(review);
    }
    const { text } = await turn;
    let last: Task | undefined;
    await waitUntil(
      async () => {
        last = await task();
        return ['completed', 'failed', 'canceled'].includes(last?.status ?? '');
      },
      { message: 'the turn to end' },
    );
    return {
      problem,
      newRun: started.text.includes('THREAD_NOT_FOUND') ? 'refused' : started.text,
      answer,
      replied: text.includes(`steered:${MESSAGE}`),
      status: last?.status,
      billing: last?.usage?.billing,
    };
  } finally {
    await home.dispose();
    await plan.stop(true);
  }
}

const found = await withEmptyHome(async () => ({
  going: await afterSignIn('hold', 'message'),
  waiting: await afterSignIn('approve-command', 'message'),
  stopped: await afterSignIn('hold', 'stop'),
}));

const REFUSED = { problem: 'needs-setup', newRun: 'refused' };

test.each(['going', 'waiting'] as const)(
  'a message reaches a turn on the key that is %s, which answers it there, though no new run may start',
  (name) => {
    expect(found[name]).toEqual({
      ...REFUSED,
      answer: 'admitted',
      replied: true,
      status: 'completed',
      billing: ['api-key'],
    });
  },
);

test('a turn on the key that is going can still be stopped', () => {
  expect(found.stopped).toMatchObject({ ...REFUSED, answer: 200, status: 'canceled' });
});
