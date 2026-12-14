/**
 * The restart outcome matrix of COR-3131, one test per row, titled `row <N>`. Every scenario starts
 * the scripted fake App Server as real child processes (see `scenario.test-support.ts`), and waits
 * on conditions, never on time. The fake keeps a rollout in the shared `CODEX_HOME` for each thread
 * that ran a turn, and refuses `thread/resume` for one that never did, as Codex does.
 *
 * | #  | Interleaving or failure              | Required result                                          |
 * | -- | ------------------------------------ | -------------------------------------------------------- |
 * | 1  | Restart while idle                   | New token and `processId`; handle runs a turn; `closed` unsettled |
 * | 2  | Restart with a turn running          | The turn ends with `CodexRestartedError`; the handle runs a turn |
 * | 3  | Token rejected mid-turn              | `failed`, `isCredentialRejected`; after `restart()` a turn runs |
 * | 4  | Token function fails on restart      | `CodexCredentialError`; the old child keeps serving      |
 * | 5  | New child fails its handshake        | That error; client closed; handles reject with it        |
 * | 6  | Resume fails for one thread          | That handle fails; others work; first error; client open |
 * | 7  | `close()` during restart             | `CodexClientClosedError`; no child remains               |
 * | 8  | Two `restart()` calls at once        | One new child, one token call, same outcome              |
 * | 9  | Request sent during restart          | Goes to the new child after the resumes                  |
 * | 10 | Request pending on the old child     | `CodexRestartedError`                                    |
 */
import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { CodexAppServerClient } from './client.ts';
import { isCredentialRejected, type CodexCredential } from './credential.ts';
import { everythingShown } from './error-text.test-support.ts';
import {
  CodexClientClosedError,
  CodexCredentialError,
  CodexRequestError,
  CodexRequestTimeoutError,
  CodexRestartedError,
} from './errors.ts';
import { ManualTimers } from './manual-timers.test-support.ts';
import { reportScenarios, scenario } from './scenario.test-support.ts';
import type { CodexThread } from './thread.ts';
import type { CodexTurn, CodexTurnEvent } from './turn.ts';

const SENTINEL = 'sentinel-token-9b41d7c0';

type Step = string | Error | Promise<string>;

/** A plan credential whose token function answers with each step in turn, and counts its calls. */
function script(...steps: Step[]): { credential: CodexCredential; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    credential: {
      kind: 'plan-token',
      token: () => {
        const step = steps[calls];
        calls += 1;
        if (step === undefined) throw new Error('the token function was called more than scripted');
        if (step instanceof Error) throw step;
        return step;
      },
    },
  };
}

function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function collect(turn: CodexTurn): Promise<CodexTurnEvent[]> {
  const events: CodexTurnEvent[] = [];
  for await (const event of turn) events.push(event);
  return events;
}

async function statusOf(thread: CodexThread, text: string): Promise<string> {
  const turn = await thread.startTurn(text);
  const { status } = await turn.result;
  return status;
}

async function reportedToken(client: CodexAppServerClient): Promise<string | undefined> {
  const { environment } = await client.request<{ environment: Record<string, string> }>(
    'fake/environment',
  );
  return environment['ACCESS_TOKEN'];
}

async function receivedMethods(logPath: string): Promise<string[]> {
  const log = await readFile(logPath, 'utf8');
  return log.trim().split('\n');
}

/** How many times the fake, across every child it ran as, received `method`. */
async function receivedCount(logPath: string, method: string): Promise<number> {
  const methods = await receivedMethods(logPath);
  return methods.filter((received) => received === method).length;
}

async function countProcesses(marker: string): Promise<number> {
  const table = await runWithHangGuard(['ps', '-axo', 'pid=,command=']);
  return table.stdout
    .toString()
    .split('\n')
    .filter((line) => line.includes(marker)).length;
}

/** Tracks whether `client.closed` has settled, without waiting on it. */
function watchClosed(client: CodexAppServerClient): () => boolean {
  let settled = false;
  void client.closed.then(() => {
    settled = true;
  });
  return () => settled;
}

await scenario('row 1', async ({ start }) => {
  const tokens = script('token-one', 'token-two');
  const { client } = await start({ credential: tokens.credential });
  const thread = await client.startThread();
  expect(await statusOf(thread, 'hello')).toBe('completed');
  const firstProcess = client.processId;
  expect(await reportedToken(client)).toBe('token-one');
  const closedSettled = watchClosed(client);

  await client.restart();

  expect(client.processId).not.toBe(firstProcess);
  expect(await reportedToken(client)).toBe('token-two');
  await waitUntil(() => !isAlive(firstProcess), { message: 'the old child to end' });
  // The same handle runs a turn on the new child, which has by now answered, so the old child's end was seen.
  expect(await statusOf(thread, 'hello again')).toBe('completed');
  expect(closedSettled()).toBe(false);
  expect(client.server.version).toBeDefined();
  expect(tokens.calls()).toBe(2);
});

await scenario('row 2', async ({ start }) => {
  const tokens = script('token-one', 'token-two');
  const { client } = await start({ credential: tokens.credential });
  const thread = await client.startThread();
  const turn = await thread.startTurn('hold');
  const sequence = rejectionOf(collect(turn));

  await client.restart();

  expect(await sequence).toBeInstanceOf(CodexRestartedError);
  expect(await rejectionOf(turn.result)).toBeInstanceOf(CodexRestartedError);
  expect(await statusOf(thread, 'hello')).toBe('completed');
});

await scenario('row 3', async ({ start }) => {
  const tokens = script(`${SENTINEL}-expired`, 'token-two');
  const { client } = await start({ credential: tokens.credential });
  const thread = await client.startThread();
  const turn = await thread.startTurn('hello');
  const result = await turn.result;
  expect(result.status).toBe('failed');
  expect(isCredentialRejected(result)).toBe(true);
  expect(JSON.stringify(result)).not.toContain(SENTINEL);

  await client.restart();

  expect(await statusOf(thread, 'hello again')).toBe('completed');
});

await scenario('row 4', async ({ start }) => {
  const cause = new Error('the vault is closed');
  const tokens = script('token-one', cause);
  const { client } = await start({ credential: tokens.credential });
  const thread = await client.startThread();
  expect(await statusOf(thread, 'hello')).toBe('completed');
  const firstProcess = client.processId;

  const error = await rejectionOf(client.restart());

  expect(error).toBeInstanceOf(CodexCredentialError);
  expect((error as CodexCredentialError).cause).toBe(cause);
  expect(everythingShown(error)).not.toContain('token-one');
  // The old child keeps serving.
  expect(client.processId).toBe(firstProcess);
  expect(isAlive(firstProcess)).toBe(true);
  expect(await statusOf(thread, 'hello again')).toBe('completed');
});

await scenario('row 5', async ({ start }) => {
  const tokens = script('token-one', `${SENTINEL}-fail-handshake`);
  const { client } = await start({ credential: tokens.credential });
  const thread = await client.startThread();
  expect(await statusOf(thread, 'hello')).toBe('completed');
  const firstProcess = client.processId;

  const error = await rejectionOf(client.restart());

  expect(error).toBeInstanceOf(CodexRequestError);
  expect((error as CodexRequestError).method).toBe('initialize');
  expect((error as Error).message).toContain('[redacted]');
  expect(everythingShown(error)).not.toContain(SENTINEL);
  await client.closed;
  expect(isAlive(firstProcess)).toBe(false);
  expect(await rejectionOf(thread.startTurn('hello again'))).toBe(error);
  expect(await rejectionOf(client.request('fake/environment'))).toBe(error);
  expect(await rejectionOf(client.restart())).toBe(error);
});

await scenario('row 6', async ({ scratch, start }) => {
  const logPath = join(scratch, 'received.log');
  const tokens = script('token-one', 'token-two');
  const { client } = await start({ credential: tokens.credential, logPath });
  const ran = await client.startThread();
  const neverRan = await client.startThread();
  const alsoNeverRan = await client.startThread();
  const ranToo = await client.startThread();
  expect(await statusOf(ran, 'hello')).toBe('completed');
  expect(await statusOf(ranToo, 'hello')).toBe('completed');
  const closedSettled = watchClosed(client);

  const error = await rejectionOf(client.restart());

  // The first failure, after every thread was tried.
  expect(error).toBeInstanceOf(CodexRequestError);
  expect((error as CodexRequestError).code).toBe(-32600);
  expect((error as Error).message).toContain(neverRan.id);
  expect(await receivedCount(logPath, 'thread/resume')).toBe(4);
  expect(await rejectionOf(neverRan.startTurn('hello'))).toBe(error);
  expect(await rejectionOf(alsoNeverRan.startTurn('hello'))).toBeInstanceOf(CodexRequestError);
  expect(await statusOf(ran, 'again')).toBe('completed');
  expect(await statusOf(ranToo, 'again')).toBe('completed');
  // The client is open: a new thread starts and runs.
  const fresh = await client.startThread();
  expect(await statusOf(fresh, 'hello')).toBe('completed');
  expect(closedSettled()).toBe(false);
});

await scenario('row 7', async ({ scratch, start }) => {
  // While the token function is still deciding.
  const held = Promise.withResolvers<string>();
  const tokens = script('token-one', held.promise);
  const { client } = await start({ credential: tokens.credential });
  const restarting = rejectionOf(client.restart());
  await waitUntil(() => tokens.calls() === 2, { message: 'the token function to be asked' });
  await client.close();
  expect(await restarting).toBeInstanceOf(CodexClientClosedError);
  held.resolve('late-token');

  // While the new child is still answering `initialize`: it must not outlive the close.
  const marker = `marker-${randomUUID()}`;
  const logPath = join(scratch, 'received.log');
  const hanging = script('token-one', `${SENTINEL}-hang-handshake`);
  const second = await start({
    credential: hanging.credential,
    logPath,
    extraArguments: [marker],
  });
  expect(await countProcesses(marker)).toBe(1);
  const handshaking = rejectionOf(second.client.restart());
  await waitUntil(async () => (await receivedCount(logPath, 'initialize')) === 2, {
    message: 'the new child to receive initialize',
  });
  expect(await countProcesses(marker)).toBe(2);
  await second.client.close();
  expect(await handshaking).toBeInstanceOf(CodexClientClosedError);
  expect(await countProcesses(marker)).toBe(0);

  // Right after the swap: the old child's pending request fails with the restart, and its
  // continuation closes the client before the old child has ended and before any resume.
  const lateMarker = `marker-${randomUUID()}`;
  const swapping = script('token-one', 'token-two');
  const third = await start({ credential: swapping.credential, extraArguments: [lateMarker] });
  const closing = rejectionOf(third.client.request('fake/never')).then(() => third.client.close());
  const swapped = rejectionOf(third.client.restart());
  expect(await swapped).toBeInstanceOf(CodexClientClosedError);
  await closing;
  expect(await countProcesses(lateMarker)).toBe(0);
});

await scenario('row 8', async ({ scratch, start }) => {
  const logPath = join(scratch, 'received.log');
  const held = Promise.withResolvers<string>();
  const tokens = script('token-one', held.promise);
  const { client } = await start({ credential: tokens.credential, logPath });
  const firstProcess = client.processId;

  const first = client.restart();
  const second = client.restart();
  expect(second).toBe(first);
  held.resolve('token-two');
  await Promise.all([first, second]);

  expect(tokens.calls()).toBe(2);
  expect(client.processId).not.toBe(firstProcess);
  expect(await receivedCount(logPath, 'initialize')).toBe(2);
  expect(await reportedToken(client)).toBe('token-two');

  // The same outcome for a failure: both calls reject with the one error.
  const failing = script('token-one', new Error('the vault is closed'));
  const other = await start({ credential: failing.credential });
  const a = rejectionOf(other.client.restart());
  const b = rejectionOf(other.client.restart());
  const [errorA, errorB] = await Promise.all([a, b]);
  expect(errorA).toBeInstanceOf(CodexCredentialError);
  expect(errorB).toBe(errorA);
  expect(failing.calls()).toBe(2);
});

await scenario('row 9', async ({ scratch, start }) => {
  const logPath = join(scratch, 'received.log');
  const held = Promise.withResolvers<string>();
  const tokens = script('token-one', held.promise);
  const { client } = await start({ credential: tokens.credential, logPath });
  const thread = await client.startThread();
  expect(await statusOf(thread, 'hello')).toBe('completed');
  const firstProcess = client.processId;

  const restarting = client.restart();
  await waitUntil(() => tokens.calls() === 2, { message: 'the restart to be under way' });
  const during = thread.startTurn('during');
  held.resolve('token-two');
  await restarting;
  const turn = await during;
  const { status } = await turn.result;
  expect(status).toBe('completed');

  const methods = await receivedMethods(logPath);
  const resumed = methods.lastIndexOf('thread/resume');
  const turns = methods.flatMap((method, index) => (method === 'turn/start' ? [index] : []));
  expect(turns).toHaveLength(2);
  expect(resumed).toBeGreaterThan(-1);
  // The second turn left only after the new child resumed the thread, and went to the new child.
  expect(turns[1]).toBeGreaterThan(resumed);
  expect(methods.indexOf('initialize', 1)).toBeLessThan(resumed);
  expect(client.processId).not.toBe(firstProcess);
});

await scenario('row 10', async ({ start }) => {
  const tokens = script('token-one', 'token-two');
  const { client } = await start({ credential: tokens.credential });
  const pending = rejectionOf(client.request('fake/never'));

  await client.restart();

  expect(await pending).toBeInstanceOf(CodexRestartedError);
});

await scenario(
  'a request gated behind a restart times out at its own limit, and the token wait is bounded by the client limit',
  async ({ start }) => {
    const timers = new ManualTimers();
    // The second token function call never settles.
    const tokens = script('token-one', new Promise<string>(() => {}));
    const { client } = await start({
      credential: tokens.credential,
      timers,
      requestTimeoutMilliseconds: 500,
    });
    const firstProcess = client.processId;
    const restarting = rejectionOf(client.restart());
    await waitUntil(() => tokens.calls() === 2, { message: 'the token function to be asked' });
    await waitUntil(() => timers.delays.includes(500), { message: 'the token wait limit' });

    // The request waits behind the gate, and its limit covers that wait.
    const gated = rejectionOf(client.request('account/read', {}, { timeoutMilliseconds: 100 }));
    await waitUntil(() => timers.delays.includes(100), { message: 'the request limit' });
    timers.fire(100);
    const timedOut = await gated;
    expect(timedOut).toBeInstanceOf(CodexRequestTimeoutError);
    expect((timedOut as CodexRequestTimeoutError).method).toBe('account/read');
    expect((timedOut as CodexRequestTimeoutError).timeoutMilliseconds).toBe(100);

    // The token function never settles: restart gives up, naming the timeout as the cause.
    timers.fire(500);
    const failed = await restarting;
    expect(failed).toBeInstanceOf(CodexCredentialError);
    expect((failed as CodexCredentialError).cause).toBeInstanceOf(CodexRequestTimeoutError);
    // No new child; the gate is down and the old child still answers.
    expect(client.processId).toBe(firstProcess);
    const account = await client.readAccount();
    expect(account.account).toBeNull();
  },
);

await scenario(
  'a request that waited behind a restart that then finishes is answered by the new child',
  async ({ start }) => {
    const timers = new ManualTimers();
    const held = Promise.withResolvers<string>();
    const tokens = script('token-one', held.promise);
    const { client } = await start({ credential: tokens.credential, timers });
    const restarting = client.restart();
    await waitUntil(() => tokens.calls() === 2, { message: 'the token function to be asked' });
    const gated = client.readAccount();
    held.resolve('token-two');
    await restarting;
    const answered = await gated;
    expect(answered.account).toBeNull();
  },
);

await scenario(
  'closing while the new child is being spawned ends it before closed settles',
  async ({ start }) => {
    const marker = `marker-${randomUUID()}`;
    const spawned = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const tokens = script('token-one', 'token-two');
    const { client } = await start({
      credential: tokens.credential,
      extraArguments: [marker],
      // The new child has spawned, and the client has not taken it over yet.
      afterRestartSpawn: async () => {
        spawned.resolve();
        await released.promise;
      },
    });
    const restarting = rejectionOf(client.restart());
    await spawned.promise;
    expect(await countProcesses(marker)).toBe(2);

    const closing = client.close();
    await client.closed;
    // Once `closed` has settled, neither child remains, though the restart has not moved yet.
    const remaining = await countProcesses(marker);
    released.resolve();
    expect(remaining).toBe(0);
    await closing;
    expect(await restarting).toBeInstanceOf(CodexClientClosedError);
    expect(await countProcesses(marker)).toBe(0);
  },
);

reportScenarios();
