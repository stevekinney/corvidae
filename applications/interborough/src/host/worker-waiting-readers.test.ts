/**
 * COR-3671: who is told which Worker a run uses. Whoever paired it reads its name, at a browser. An
 * API key of theirs may read the same run, and reads no name, no identifier and no connection in
 * anything the host gives it. What is stored names nobody.
 */
import { modelWorkflowId } from '@lostgradient/bureau';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

import { oneLine } from '~/src/lib/one-line.ts';
import { executeCliWithDispatchAssertions as executeCli } from './cli-dispatch.test-support.ts';
import {
  agentWorld,
  MODEL,
  NOWHERE,
  onWorker,
  type AgentWorld,
} from './worker-agent.test-support.ts';
import { ROWS } from './worker-enrollment.test-support.ts';
import { modelWorker } from './worker-model-step.test-support.ts';
import { pairAgain, pairedPeer } from './worker-presence.test-support.ts';
import { createTurns, TURNS } from './worker-waiting.test-support.ts';

const LABEL = 'Planted name of the Worker';
const NOBODYS_WAIT = 'Waiting for its Worker to start. Nothing has been sent.';
const NOBODYS_END = "Its Worker didn't connect within 10 minutes. Nothing was sent.";
const endOf = (label: string) => `${label} didn't connect within 10 minutes. Nothing was sent.`;
const KEY_RUN = "An API key can't use a paired Worker. Start this from Interborough.";

const turns = createTurns();
let world: AgentWorld;
let made = 0;
const fresh = (name: string) => `${name}-${++made}`;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  world = await agentWorld({ timers: turns.timers });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  await waitUntil(() => turns.counting() === 0, { message: 'every wait to be over' });
});
afterAll(() => world.dispose());

async function taskAs(actor: string, taskId: string) {
  const { result, error } = await world.call(actor, 'bureau.tasks.get', { taskId });
  expect(error, actor).toBeUndefined();
  return result;
}

/** A chat of hers that waits for a Worker that never started, and its run. */
async function waitingChat() {
  const own = await pairedPeer(world, world.me, LABEL);
  const agent = fresh('agent');
  const { error } = await world.create(
    world.me,
    agent,
    onWorker(own.installationId, { a2a: true }),
  );
  expect(error).toBeUndefined();
  const contextId = fresh('chat');
  const streamed = world.chat(world.me, agent, contextId);
  let run = '';
  await waitUntil(
    async () => {
      const { result } = await world.call(world.me, 'bureau.tasks.list', { limit: 100 });
      const task = result.tasks.find((each: any) => each.contextId === contextId);
      run = task?.id ?? '';
      return task?.waiting !== undefined;
    },
    { message: 'the chat to wait for its Worker' },
  );
  cleanups.push(() => world.host().bureau.tasks.cancel(run));
  return { own, agent, contextId, streamed, run };
}

const SSE = { accept: 'text/event-stream' };
const textAs = async (actor: string, path: string, headers: Record<string, string> = {}) => {
  const response = await world.fetchAs(actor, path, { headers });
  return `${response.status} ${await response.text()}`;
};
/** The run as it goes on, over both doors that stream one. */
const followed = (actor: string, run: string) => ({
  'the stream of the run': textAs(actor, `/bureau/ag-ui/runs/${run}`, SSE),
  'the events of the task': textAs(
    actor,
    `/bureau/v1/subscriptions/bureau.tasks.events?taskId=${run}`,
    SSE,
  ),
});

/** The command line, as somebody uses it who is `actor`. */
type CommandAs = (
  actor: string,
  output: 'text' | 'json',
  ...words: readonly string[]
) => Promise<string>;

/** What an A2A caller with the credential of `actor` is answered. */
async function overA2A(actor: string, agent: string, method: string, params: object) {
  const answered = await world.fetchAs(actor, `/bureau/a2a/${agent}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'A2A-Version': '1.0' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return `${answered.status} ${await answered.text()}`;
}

type WaitingChat = Awaited<ReturnType<typeof waitingChat>>;

/** Everything the host answers `actor` about one run, once it is read. */
async function readings(actor: string, { run, contextId, agent }: WaitingChat, typed: CommandAs) {
  const operation = async (method: string, params: object) =>
    JSON.stringify(await world.call(actor, method, params));
  return {
    get: await operation('bureau.tasks.get', { taskId: run }),
    list: await operation('bureau.tasks.list', { limit: 100 }),
    inspect: await operation('bureau.tasks.inspect', { taskId: run }),
    explain: await operation('bureau.tasks.explain', { runId: run }),
    timeline: await operation('bureau.runs.timeline', { runId: run }),
    chat: await operation('bureau.contexts.get', { contextId }),
    chats: await operation('bureau.contexts.list', {}),
    window: await operation('bureau.contexts.window', { contextId }),
    notifications: await operation('bureau.notifications.list', {}),
    workflows: await operation('bureau.workflows.runs.list', {}),
    step: await operation('bureau.workflows.runs.get', {
      runId: modelWorkflowId(run, 0),
    }),
    'the same over A2A': await overA2A(actor, agent, 'GetTask', { id: run }),
    messages: await textAs(actor, `/bureau/ag-ui/threads/${contextId}/messages`),
    'command as text': await typed(actor, 'text', 'runs', 'get', '--kind', 'task', run),
    'command as JSON': await typed(actor, 'json', 'runs', 'get', '--kind', 'task', run),
    'command that lists': await typed(actor, 'json', 'runs', 'list', '--kind', 'task'),
  };
}

/** Which of `texts` holds a word that tells somebody which Worker it is. */
function telling(texts: Record<string, string>, ...planted: string[]): string[] {
  const marks = [...planted, '"installationId"', '"connection"', 'worker/openai'];
  return Object.entries(texts).flatMap(([name, text]) =>
    marks.filter((mark) => text.includes(mark)).map((mark) => `${name}: ${mark}`),
  );
}

describe('who reads the name of a run’s Worker', () => {
  // spawn-free: the command runs in this process, over the injected fetch to the host in it.
  test('is whoever paired it, and nobody else, while it waits and once it is over', async () => {
    const commandAs: CommandAs = async (actor, output, ...words) => {
      const answered = await executeCli([...words, '--output', output], {
        fetch: (input, init) => {
          const { pathname, search } = new URL(
            input instanceof Request ? input.url : String(input),
          );
          return world.fetchAs(actor, `${pathname}${search}`, init);
        },
      });
      return `${answered.exitCode} ${answered.stdout} ${answered.stderr}`;
    };
    const hook = await world.call(world.me, 'bureau.hooks.create', {
      name: 'Every end',
      events: ['run.settled'],
      action: { type: 'webhook', url: 'https://hooks.example.com/ends' },
    });
    expect(hook.error).toBeUndefined();
    const chat = await waitingChat();
    const { own, streamed, run } = chat;
    const { installationId } = own;
    const planted = [LABEL, installationId];
    const worker = { installationId, label: LABEL, connection: 'openai', billing: 'api-key' };

    expect(await taskAs(world.me, run)).toMatchObject({
      status: 'working',
      worker,
      waiting: {
        reason: 'worker-offline',
        message: `Waiting for ${LABEL}. Start the Worker on Interborough's computer. Nothing has been sent.`,
      },
    });
    const keys = await taskAs('key:admin', run);
    expect(keys).not.toHaveProperty('worker');
    expect(keys.waiting).toEqual({ reason: 'worker-offline', message: NOBODYS_WAIT });
    expect(telling(await readings('key:admin', chat, commandAs), ...planted)).toEqual([]);
    // Nobody else may read the run at all.
    for (const actor of ['other-admin', 'bob', 'key:robot', 'key:operator']) {
      const answered = await world.call(actor, 'bureau.tasks.get', { taskId: run });
      expect(answered.error, actor).toBeDefined();
      expect(telling({ [actor]: JSON.stringify(answered) }, ...planted)).toEqual([]);
    }

    const streams = followed('key:admin', run);
    const hers = followed(world.me, run);
    await turns.pass(TURNS);
    expect(await streamed).toContain(endOf(LABEL));
    for (const [name, text] of Object.entries(hers))
      expect(await text, name).toContain(endOf(LABEL));
    for (const [name, text] of Object.entries(streams)) {
      expect(await text, name).toContain(NOBODYS_END);
      expect(telling({ [name]: await text }, ...planted)).toEqual([]);
    }
    const ended = await taskAs(world.me, run);
    expect(ended).toMatchObject({ status: 'failed', worker });
    // What her run's page shows of it.
    expect(oneLine(ended.statusMessage)).toBe(endOf(LABEL));
    const over = await readings('key:admin', chat, commandAs);
    // Each is an answer, so the search is of the right things. The step itself is nobody's to read.
    const refusedReads = Object.entries(over).filter(([, text]) => text.includes('"error":{'));
    expect(refusedReads.map(([name]) => name)).toEqual(['step']);
    expect(over.get).toContain(NOBODYS_END);
    expect(over['command as text']).toContain(NOBODYS_END);
    expect(telling(over, ...planted)).toEqual([]);
    // Why it ended and what to do next, in the same words for her as for a key.
    const why = await world.call(world.me, 'bureau.tasks.explain', { runId: run });
    expect(why.result).toMatchObject({
      summary: 'The run failed because its Worker was away for 10 minutes.',
      cause: { code: 'worker-wait-expired' },
      remediation: 'Start the Worker on its computer, then run it again.',
    });
    expect(telling({ why: JSON.stringify(why) }, ...planted)).toEqual([]);
    expect(over.explain).toContain(why.result.summary);

    // What is stored of the run, and what was sent out about it, names nobody either.
    const { bureau } = world.host();
    const ends = () => world.hooked.filter(({ body }) => JSON.stringify(body).includes(run));
    await waitUntil(() => ends().length > 0, { message: 'the end of the run to be told' });
    expect(telling({ hook: JSON.stringify(ends()) }, ...planted)).toEqual([]);
    const record = JSON.stringify(await bureau.internals.taskRegistry.record(run));
    expect(record).toContain(NOBODYS_END);
    expect(record).not.toContain(LABEL);
    for await (const [key, value] of world.storage().scan(''))
      if (!key.startsWith(ROWS))
        expect(new TextDecoder().decode(value).includes(LABEL), key).toBe(false);

    // Removed, and then paired again by another name: her old run has the name of the moment.
    await world.revoke(installationId);
    expect(await taskAs(world.me, run)).toMatchObject({ worker });
    await pairAgain(world, own, world.me, 'Kitchen server');
    const renamed = await taskAs(world.me, run);
    expect(renamed.worker).toEqual({ ...worker, label: 'Kitchen server' });
    expect(renamed.statusMessage).toContain(endOf('Kitchen server'));
    expect(JSON.stringify(await taskAs('key:admin', run))).not.toContain('Kitchen');
  });
});

describe('a file agent on a Worker, which an API key starts', () => {
  test('asks nobody anything, whether its Worker is paired, was removed or never was', async () => {
    const paired = await pairedPeer(world, world.me, LABEL);
    const removed = await pairedPeer(world, world.me, LABEL);
    const held = await modelWorker(world, paired, undefined, { models: [MODEL] });
    cleanups.push(() => held.worker[Symbol.dispose]());
    const before = world.hostAsked.length;
    const answers: Record<string, string> = {};
    for (const [name, installation] of Object.entries({
      paired: paired.installationId,
      removed: removed.installationId,
      unknown: NOWHERE,
    })) {
      const agent = fresh('agent');
      if (name === 'unknown') await world.put(agent, fileOf(installation));
      else await world.create(world.me, agent, onWorker(installation, { a2a: true }));
      expect(await world.bytes(agent)).toContain(installation);
      if (name === 'removed') await world.revoke(installation);
      answers[`${name}, chat`] = await world.chat('key:admin', agent, fresh('chat'));
      const message = { messageId: fresh('m'), role: 'ROLE_USER', parts: [{ text: 'Hello?' }] };
      answers[`${name}, A2A`] = await overA2A('key:admin', agent, 'SendMessage', { message });
      const schedule = await world.call('key:admin', 'bureau.schedules.create', {
        agentName: agent,
        spec: '1d',
        input: 'Go.',
      });
      const fired =
        schedule.result === undefined
          ? schedule
          : await world.call('key:admin', 'bureau.schedules.runnow', {
              scheduleId: schedule.result.id,
            });
      answers[`${name}, schedule`] =
        fired.result?.taskId === undefined
          ? JSON.stringify(fired)
          : JSON.stringify(await world.host().bureau.tasks.wait(fired.result.taskId));
    }
    // A start that becomes a run says the one text.
    for (const way of ['chat', 'A2A', 'schedule'])
      expect(answers[`paired, ${way}`], way).toContain(KEY_RUN);
    // The others are refused before there is a run, as they are for a person (COR-3670), and alike.
    for (const name of ['removed', 'unknown']) {
      for (const way of ['chat', 'schedule'])
        expect(answers[`${name}, ${way}`], way).toContain("This Worker isn't paired.");
      expect(answers[`${name}, A2A`]).toStartWith('404 ');
    }
    expect(held.calls).toEqual([]);
    expect(world.hostAsked).toHaveLength(before);
  });

  test('and which the person retries, asks nobody anything either', async () => {
    const own = await pairedPeer(world, world.me, LABEL);
    const held = await modelWorker(world, own, undefined, { models: [MODEL] });
    cleanups.push(() => held.worker[Symbol.dispose]());
    const agent = fresh('agent');
    await world.create(world.me, agent, onWorker(own.installationId));
    const contextId = fresh('chat');
    expect(await world.chat('key:admin', agent, contextId)).toContain(KEY_RUN);
    const listed = await world.call(world.me, 'bureau.tasks.list', { contextId });
    const [{ id: runId }] = listed.result.tasks;
    for (const actor of ['key:admin', world.me]) {
      const why = await world.call(actor, 'bureau.tasks.explain', { runId });
      expect(why.result, actor).toMatchObject({
        summary:
          'The run failed because an API key started it, and only a person can use a paired Worker.',
        remediation: 'Ask a signed-in person to start a new run.',
      });
      expect(telling({ why: JSON.stringify(why) }, LABEL, own.installationId)).toEqual([]);
    }

    const again = await world.call(world.me, 'bureau.contexts.resumeturn', {
      contextId,
      runId,
      commandId: `retry:${runId}`,
    });

    // The words are still the key's, whoever asks for the answer.
    await world.host().bureau.tasks.wait(again.result.runId);
    expect(JSON.stringify(await taskAs(world.me, again.result.runId))).toContain(KEY_RUN);
    expect(held.calls).toEqual([]);
  });
});

/** The file of an agent on an installation nobody can choose, which only a hand can write. */
const fileOf = (installation: string) =>
  `---\nname: Agent\nmodel: worker/openai/${MODEL}\nworker:\n  installation: ${installation}\n  billing: api-key\na2a: true\n---\nAnswer.\n`;
