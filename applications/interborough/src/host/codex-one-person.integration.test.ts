/**
 * COR-3660: Codex runs only on a one-person install. One home uses Codex, and is then started as a
 * host with members, once in hosted mode and once without it, over HTTP. The stand-in for Codex
 * writes down every command and every method it is sent.
 *
 * The hosts and their children run at module scope, off the per-test clock, and each test reads what
 * was recorded.
 */
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createCodexHome,
  DELEGATE_AGENT,
  DIRECT_AGENT,
  withEmptyHome,
  type HostKind,
} from './codex-one-person.test-support.ts';

const SENTENCE = 'Codex runs only on a one-person install of Interborough.';
const REMOVE_THE_TOOL =
  'An administrator can remove the Codex tool from this agent’s file to use it again.';
/** Why the Codex agent's own turn could not go on with the agent it started with (COR-3265). */
const STOPPED = `The snapshot of "${DIRECT_AGENT}" cannot be rebuilt: ${SENTENCE}`;
const NOT_REBUILT = 'Recovered run could not be reconstructed';
/** The answers to the three approvals `leaveWaiting` leaves. */
const UNANSWERABLE = Array.from({ length: 3 }, () => ({ weftCode: 'NotFound' }));
const CRASH = fileURLToPath(new URL('codex-one-person-crash.test-support.ts', import.meta.url));

type Home = Awaited<ReturnType<typeof createCodexHome>>;

interface Task {
  readonly contextId: string;
  readonly status: string;
  readonly statusMessage: string | null;
}

interface Definition {
  readonly id: string;
  readonly state: string;
  readonly problem: { readonly code: string; readonly message: string } | null;
}

/** The agent files' names and bytes. */
function agentFiles({ home }: Home): Record<string, string> {
  const directory = join(home, 'agents');
  return Object.fromEntries(
    readdirSync(directory)
      .toSorted()
      .map((name) => [name, readFileSync(join(directory, name)).toString('base64')]),
  );
}

/** What Codex was run for, past asking which release it is. */
const runs = (home: Home): string[] =>
  home.commands().filter((command) => !command.startsWith('--version '));

/** The last task of the chat `threadId`. */
async function lastTask(home: Home, threadId: string): Promise<Task | undefined> {
  const { result } = await home.operation<{ tasks: Task[] }>('member', 'bureau.tasks.list');
  return result?.tasks.find(({ contextId }) => contextId === threadId);
}

/** How the turn that ran inside the delegate agent's call ended, once recovery has ended it. */
async function recoveredDelegation(home: Home) {
  let metadata: Readonly<Record<string, unknown>> = {};
  await waitUntil(
    async () => {
      const chat = await home.host().bureau.contexts.get(`waiting-${DELEGATE_AGENT}`);
      metadata = chat?.metadata ?? {};
      return metadata['lastRunStatus'] !== 'running';
    },
    { message: 'the delegated turn to end' },
  );
  return { status: metadata['lastRunStatus'], error: metadata['lastError'] };
}

/** What a person and an administrator get from the host, for the pages and for a chat. */
async function answersOf(home: Home) {
  const routes = [
    ['GET', '/host/codex'],
    ['GET', '/host/codex/models'],
    ['POST', '/host/codex/install'],
  ] as const;
  const administrator = [];
  const member = [];
  for (const [method, path] of routes) {
    administrator.push(await home.request('administrator', method, path));
    const { status } = await home.request('member', method, path);
    member.push(status);
  }
  const { result } = await home.operation<{ agents: Definition[] }>(
    'member',
    'bureau.agents.definitions.list',
  );
  const definitions = Object.fromEntries(
    [DIRECT_AGENT, DELEGATE_AGENT].map((id) => {
      const found = result?.agents.find((agent) => agent.id === id);
      return [id, { state: found?.state, problem: found?.problem ?? null }];
    }),
  );
  return { administrator, member, definitions };
}

/** How the host refuses an answer to each of `reviews`. */
async function refusalsOf(home: Home, reviews: readonly string[]) {
  const refusals = [];
  for (const review of reviews) {
    const { error } = await home.approve(review);
    refusals.push(error?.data);
  }
  return refusals;
}

/** Starts the home once more: how the host answers, and what the start ran and logged. */
async function startedAgain(home: Home, kind: HostKind) {
  await home.forget();
  await home.start(kind);
  const { status } = await home.request('administrator', 'GET', '/host/codex');
  await home.stop();
  return { status, runs: runs(home), logged: [...home.logged] };
}

/** How Settings and Capabilities list the Codex plugin. */
async function listedPlugin(home: Home) {
  const { text } = await home.request('administrator', 'GET', '/host/plugins');
  const { plugins } = JSON.parse(text) as {
    plugins: { status: string; descriptor: { name: string }; lastListing?: { tools: unknown[] } }[];
  };
  const { status, lastListing } = plugins.find(({ descriptor }) => descriptor.name === 'codex')!;
  return { status, lastListing };
}

/** The Codex tools the agent editor offers. */
async function offeredTools(home: Home): Promise<string[]> {
  const { result } = await home.operation<{ tools: { name: string }[] }>(
    'member',
    'bureau.agents.catalog',
  );
  return result!.tools.map(({ name }) => name).filter((name) => name.startsWith('codex:'));
}

/** Sends both agents a message in a new chat and a saved one, then runs each as a task and on a schedule. */
async function startEverything(home: Home) {
  const chats: string[] = [];
  for (const agent of [DIRECT_AGENT, DELEGATE_AGENT]) {
    for (const threadId of [`new-${agent}`, `saved-${agent}`]) {
      const answer = await Promise.race([
        home.send('member', agent, threadId, 'hello').then(({ text }) => text),
        // Where Codex runs, the delegate agent waits here for its call's approval.
        waitForReview(home, threadId),
      ]);
      chats.push(answer);
    }
  }
  const started: string[] = [];
  for (const agent of [DIRECT_AGENT, DELEGATE_AGENT]) {
    const ended = await home
      .host()
      .bureau.tasks.start(agent, 'hello')
      .then(
        () => 'started',
        (error: Error) => error.message,
      );
    started.push(ended);
  }
  return { chats, started, scheduled: await runSchedules(home) };
}

/** Runs each agent's schedule now, and says how each run ended. */
async function runSchedules(home: Home) {
  const { schedules } = home.host().bureau;
  const ended: string[] = [];
  const listed = await schedules.list();
  for (const { id } of listed!.items) {
    const run = await schedules.runNow(id);
    if (run?.outcome !== 'started') throw new Error(`The schedule run was ${run?.outcome}`);
    let status = 'working';
    await waitUntil(
      async () => {
        const { result } = await home.operation<Task>('administrator', 'bureau.tasks.get', {
          taskId: run.workflowId,
        });
        status = result?.status ?? status;
        return status !== 'working';
      },
      { message: 'the scheduled run to end' },
    );
    ended.push(status);
  }
  return ended;
}

async function waitForReview(home: Home, threadId: string): Promise<string> {
  await home.pendingReview(threadId).catch(() => undefined);
  return `waiting for a review of ${threadId}`;
}

/** A home that used Codex, stopped cleanly, and started with members. */
async function upgraded(kind: HostKind) {
  const home = await createCodexHome();
  const other = await createCodexHome();
  try {
    await home.setUp(kind);
    await home.saveChats();
    const reviews = await home.leaveWaiting();
    const before = agentFiles(home);
    const binding = join(home.sessions, 'interborough-daemon-binding');
    const bound = existsSync(binding);
    await home.stop();
    await home.forget();

    await home.start(kind);
    const stopped = [
      await lastTask(home, `waiting-${DIRECT_AGENT}`),
      await lastTask(home, `waiting-${DELEGATE_AGENT}`),
      await lastTask(home, `asking-${DELEGATE_AGENT}`),
    ].map((task) => `${task?.status}: ${task?.statusMessage}`);
    const answers = await answersOf(home);
    const offered = await offeredTools(home);
    const plugin = await listedPlugin(home);
    const resolved = await refusalsOf(home, reviews);
    const listed = await home.operation<{ reviews: unknown[] }>('member', 'bureau.reviews.list');
    const work = await startEverything(home);
    await home.stop();
    const first = { runs: runs(home), methods: home.methods(), logged: [...home.logged] };
    const after = agentFiles(home);

    // The next start finds a server that ran on the plan.
    await writeFile(binding, 'plan-token:made-up-digest', { mode: 0o600 });
    const plan = { ...(await startedAgain(home, kind)), bound: existsSync(binding) };

    // Then one that will not stop, and one no Codex program is left for.
    await writeFile(binding, 'api-key:made-up-digest', { mode: 0o600 });
    await home.refuseStop();
    const refused = await startedAgain(home, kind);
    // A folder in the file's place cannot be read, whoever runs the test.
    await rm(binding);
    await mkdir(binding);
    const unreadable = await startedAgain(home, kind);
    await rename(home.executable, `${home.executable}-gone`);
    const missing = await startedAgain(home, kind);

    return {
      sessions: home.sessions,
      stopped,
      answers,
      offered,
      plugin,
      resolved,
      waitingReviews: listed.result?.reviews,
      work,
      before,
      after,
      bound,
      first,
      plan,
      refused,
      unreadable,
      missing,
      otherHome: other.commands(),
    };
  } finally {
    await home.dispose();
    await other.dispose();
  }
}

/** A home whose host was killed with its turns waiting, started with members a lease later. */
async function crashed(kind: HostKind) {
  const home = await createCodexHome();
  const child = spawnWithHangGuard([process.execPath, CRASH, home.root, home.workspaceId, kind]);
  try {
    let printed = '';
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      printed += chunk;
      if (printed.includes('{"reviews"') && printed.endsWith('\n')) break;
    }
    const line = printed.split('\n').find((each) => each.startsWith('{"reviews"'));
    const { reviews } = JSON.parse(line!) as { reviews: string[] };
    child.kill('SIGKILL');
    await child.exited;
    await home.forget();

    // The dead process holds its work for the thirty seconds of its lease.
    home.runtime.advance(31_000);
    await home.start(kind);
    const direct = await lastTask(home, `waiting-${DIRECT_AGENT}`);
    const resolved = await refusalsOf(home, reviews);
    const delegated = await recoveredDelegation(home);
    await home.stop();
    // The delegated turn's task record follows at the next start.
    await home.start(kind);
    const delegatedTask = await lastTask(home, `waiting-${DELEGATE_AGENT}`);
    return { direct, delegated, delegatedTask, resolved, methods: home.methods() };
  } finally {
    child.kill('SIGKILL');
    await child.exited;
    await home.dispose();
  }
}

/** The same home, started again for one person: what COR-3660 leaves alone. */
async function onePerson() {
  const home = await createCodexHome();
  try {
    await home.setUp('one-person');
    const reviews = await home.leaveWaiting();
    await home.stop();
    await home.forget();
    await home.start('one-person');
    const direct = await home.pendingReview(`waiting-${DIRECT_AGENT}`);
    const status = await home.request('administrator', 'GET', '/host/codex');
    const offered = await offeredTools(home);
    return { reviews, direct, status, offered, methods: home.methods(), runs: runs(home) };
  } finally {
    await home.dispose();
  }
}

const evidence = await withEmptyHome(async () => ({
  members: { upgraded: await upgraded('members'), crashed: await crashed('members') },
  hosted: { upgraded: await upgraded('hosted'), crashed: await crashed('hosted') },
  onePerson: await onePerson(),
}));

for (const kind of ['members', 'hosted'] as const) {
  const found = evidence[kind].upgraded;
  const stop = `app-server daemon stop home=${found.sessions}`;

  test(`${kind}: Codex is not available, and its routes start nothing`, () => {
    const [status, models, install] = found.answers.administrator;
    expect(status?.status).toBe(200);
    expect(JSON.parse(status!.text)).toMatchObject({ available: false, reason: SENTENCE });
    expect(JSON.parse(models!.text)).toEqual({ enabled: false, models: [] });
    expect(install?.status).toBe(403);
    expect(JSON.parse(install!.text)).toEqual({
      error: 'locked',
      reason: 'deployment',
      message: SENTENCE,
    });
    expect(found.answers.member).toEqual([403, 403, 403]);
  });

  test(`${kind}: a new agent is offered neither Codex nor its tool`, () => {
    // The editor offers Codex only when the models route says it is enabled.
    expect(JSON.parse(found.answers.administrator[1]!.text)).toMatchObject({ enabled: false });
    expect(found.offered).toEqual([]);
  });

  test(`${kind}: the tools the home remembers from Codex are not listed as ones to turn on`, () => {
    expect(found.plugin).toEqual({ status: 'disabled', lastListing: undefined });
  });

  test(`${kind}: no agent starts Codex, in a new chat, a saved one, a task or a schedule`, () => {
    expect(found.first.methods).toEqual([]);
    expect(found.first.runs).toEqual([stop]);
    expect(found.work.chats).toHaveLength(4);
    for (const answer of found.work.chats) expect(answer).not.toContain('waiting for a review');
    expect(found.work.started).not.toContain('started');
    expect(found.work.scheduled).toEqual(['failed', 'failed']);
  });

  test(`${kind}: the turns a clean stop interrupted have ended`, () => {
    const [direct, delegated, asking] = found.stopped;
    expect(direct).toBe(`failed: ${STOPPED}`);
    expect(delegated).toStartWith('failed: ');
    // This turn had ended when its call asked for approval.
    expect(asking).toStartWith('completed: ');
  });

  test(`${kind}: each Codex agent keeps its file and says why it is unavailable`, () => {
    expect(Object.keys(found.before)).toHaveLength(2);
    expect(found.after).toEqual(found.before);
    expect(found.answers.definitions).toMatchObject({
      [DIRECT_AGENT]: { state: 'invalid', problem: { message: SENTENCE } },
      [DELEGATE_AGENT]: {
        state: 'invalid',
        problem: { message: SENTENCE, issues: [{ path: 'tools', message: REMOVE_THE_TOOL }] },
      },
    });
    for (const { problem } of Object.values(found.answers.definitions))
      expect(problem?.code).toBe('unavailable-on-host');
  });

  test(`${kind}: an approval Codex waited on can no longer be answered`, () => {
    expect(found.resolved).toMatchObject(UNANSWERABLE);
    expect(found.waitingReviews).toEqual([]);
  });

  test(`${kind}: a turn whose host died ends, and says so`, () => {
    const { direct, delegated, delegatedTask, resolved, methods } = evidence[kind].crashed;
    expect(direct).toMatchObject({ status: 'failed', statusMessage: STOPPED });
    expect(delegated.status).toBe('error');
    expect(delegated.error).toContain(NOT_REBUILT);
    expect(delegatedTask?.status).toBe('failed');
    expect(resolved).toMatchObject(UNANSWERABLE);
    expect(methods).toEqual([]);
  });

  test(`${kind}: a Codex server left running for the plan or a key is stopped at the start`, () => {
    expect(found.bound).toBe(true);
    expect(found.first.runs).toEqual([stop]);
    expect(found.plan).toMatchObject({ runs: [stop], bound: false });
    expect(found.otherHome).toEqual([]);
  });

  test(`${kind}: a Codex server that will not stop leaves the host running`, () => {
    expect(found.refused.status).toBe(200);
    expect(found.refused.runs).toEqual([stop]);
    expect(found.refused.logged.join('\n')).toContain('A Codex server may still be running');
  });

  test(`${kind}: a record of the server that cannot be read is said, and leaves the host running`, () => {
    expect(found.unreadable.status).toBe(200);
    expect(found.unreadable.runs).toEqual([]);
    expect(found.unreadable.logged.join('\n')).toContain(
      'A Codex server may still be running for this home. It did not stop.',
    );
  });

  test(`${kind}: with no Codex program the host says how to end the server`, () => {
    expect(found.missing.status).toBe(200);
    expect(found.missing.runs).toEqual([]);
    const logged = found.missing.logged.join('\n');
    expect(logged).toContain('A Codex server may still be running');
    expect(logged).toContain(`CODEX_HOME='${found.sessions}'`);
    expect(logged).toContain('app-server daemon stop');
  });
}

test('one person: Codex stays, and a turn that waited is rejoined', () => {
  const { reviews, direct, status, offered, methods, runs: ran } = evidence.onePerson;
  expect(offered).toEqual(['codex:delegate']);
  expect(reviews).toContain(direct);
  const answered = JSON.parse(status.text) as Record<string, unknown>;
  expect(answered).toMatchObject({ available: true });
  expect(answered).not.toHaveProperty('reason');
  expect(methods).toContain('thread/resume');
  expect(ran.some((command) => command.includes('daemon stop'))).toBe(false);
});
