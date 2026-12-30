/**
 * COR-3670: an agent file that names the shipped `corvidae-worker`, a process on a computer of its
 * own, through a real host that stops and starts. The host has an OpenAI key of its own, and a
 * second Worker with the same name, connection and model runs beside the named one. What counts is
 * how often each provider was asked, and with whose key.
 */
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';

import { agentWorld, fileOfLead, onWorker } from './worker-agent.test-support.ts';
import { MODEL, openComputers } from './worker-computer.test-support.ts';

const ANSWER = 'The answer of the Worker.';
const FIRST_KEY = 'sk-planted-key-of-the-first-worker';
const SECOND_KEY = 'sk-planted-key-of-the-second-worker';
/** What the host offers every other agent, whatever its file lists. */
const OFFERED = /requestHumanInput|scheduleWakeup|decide/u;

/** Requests by step of the scenario, as the pull request reports them. */
const counted: Record<string, number> = {};

// The scenario starts processes, so it runs at module scope, where no per-test timeout applies.
const ran = await outcomeOf(async () => {
  await using computers = await openComputers();
  const world = await agentWorld({ solo: true });
  try {
    const { asked } = computers;
    const first = await computers.computer(world, 'first', FIRST_KEY);
    const second = await computers.computer(world, 'second', SECOND_KEY);
    await second.run();
    const running = await first.run();

    /** Does `work`, and answers how many requests it made, all of them the first Worker's. */
    async function during(step: string, work: () => Promise<unknown>): Promise<void> {
      const before = asked.length;
      await work();
      const made = asked.slice(before);
      counted[step] = made.length;
      for (const { authorization, body } of made) {
        expect(authorization, step).toBe(`Bearer ${FIRST_KEY}`);
        expect(JSON.stringify(body), step).not.toMatch(OFFERED);
        expect(body['tools'] ?? [], step).toEqual([]);
      }
      expect(world.hostAsked, step).toEqual([]);
    }
    const chat = async (contextId: string, agent = 'personal') => {
      const answered = await world.chat('local', agent, contextId);
      expect(answered).toContain(ANSWER);
      return /"messageId":"([^"]+)"/u.exec(answered)![1]!;
    };

    const definition = onWorker(first.installationId, { model: `worker/openai/${MODEL}` });
    const created = await world.create('local', 'personal', definition);
    expect(created.error).toBeUndefined();
    const file = await world.bytes('personal');

    let throughMessageId = '';
    await during('a chat', async () => {
      throughMessageId = await chat('kept');
    });
    await during('a try', async () => {
      const { result, error } = await world.try('local', definition);
      expect(error).toBeUndefined();
      const run = await world.host().bureau.tasks.wait(result.taskId);
      expect(run?.result).toMatchObject({ content: ANSWER });
    });

    // One saved and one tried agent wait for the Worker while the host stops and starts.
    await running.kill();
    await first.becomes('offline');
    const tried = await world.try('local', definition);
    const { taskId } = tried.result;
    const saved = await world
      .host()
      .bureau.tasks.start('personal', 'Hello?', { principal: world.owner });
    await waitUntil(async () => {
      const runs = await Promise.all(
        [taskId, saved.id].map((id) => world.host().bureau.tasks.get(id)),
      );
      return runs.every((run) => run?.status === 'working');
    });
    await world.restart();
    await during('two runs begun before a restart', async () => {
      await first.run();
      for (const id of [taskId, saved.id]) {
        const run = await world.host().bureau.tasks.wait(id);
        expect(run?.result).toMatchObject({ content: ANSWER });
      }
    });

    await during('a new chat after a restart', () => chat('new'));
    await during('the chat, resumed', () => chat('kept'));
    await during('a fork of the chat', async () => {
      const { result, error } = await world.call('local', 'bureau.contexts.fork', {
        contextId: 'kept',
        throughMessageId,
        commandId: 'fork',
      });
      expect(error).toBeUndefined();
      await chat(result.contextId);
    });
    await world.put('lead', fileOfLead('personal'));
    await during('a delegation', async () => {
      const answered = await world.chat('local', 'lead', 'led');
      expect(answered).toContain('led');
      expect(answered).toContain(ANSWER);
    });

    // The file is as it was saved, and the other Worker was never asked.
    expect(await world.bytes('personal')).toBe(file);
    expect(asked.map(({ authorization }) => authorization)).not.toContain(`Bearer ${SECOND_KEY}`);
    return { all: asked.length, host: world.hostAsked.length };
  } finally {
    await world.dispose();
  }
});

test('a saved agent runs on its Worker alone, once each time, with no tool offered (AC6)', () => {
  expect(rethrow(ran)).toEqual({ all: 8, host: 0 });
  expect(counted).toEqual({
    'a chat': 1,
    'a try': 1,
    'two runs begun before a restart': 2,
    'a new chat after a restart': 1,
    'the chat, resumed': 1,
    'a fork of the chat': 1,
    'a delegation': 1,
  });
});
