/**
 * COR-3669 — an agent created with `runTools: false` is granted none of `requestHumanInput`,
 * `scheduleWakeup` and `decide`, whatever the settings offer. Each place that wires those tools is
 * read here from what the model is offered: a task's run, a scheduled fire, a child run, and the
 * recovery of the first two after their process is gone.
 */
import { createAgent, type GenerateContext, type GenerateFunction } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { decode } from '@lostgradient/weft';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import type { AgentDefinitions } from './agent-catalog';
import * as agentTryModule from './agent-try';
import type { Bureau } from './bureau-types/facade';
import { catalogRunRecoveryKey } from './catalog-run-recovery-record';
import { createBureau } from './create-bureau';
import { waitForCondition } from './test';
import { createSqliteStorageFixture } from './test/storage-fixtures';
import { startFileBureau } from './testing/agent-file-bureau.test-support';
import { KNOWN_MODEL } from './testing/agent-file-fixtures.test-support';

const RUN_TOOLS = ['requestHumanInput', 'scheduleWakeup', 'decide'];
const NOTHING_GRANTED = { humanInput: false, wakeup: false, decide: false } as const;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** The names of the tools the model was last offered, by agent. */
type Offered = Map<string, string[]>;

/** Two agents that differ only in `runTools`; `hold` leaves every step without an answer. */
function agents(offered: Offered, hold: boolean): AgentDefinitions {
  const generateFor =
    (name: string): GenerateFunction =>
    async (context: GenerateContext) => {
      offered.set(
        name,
        context.toolbox.tools().map((tool) => tool.name),
      );
      if (hold) await new Promise<never>(() => {});
      return { content: 'done', toolCalls: [] };
    };
  return {
    plain: createAgent({ generate: generateFor('plain'), toolbox: createToolbox([]) }),
    without: createAgent({
      generate: generateFor('without'),
      toolbox: createToolbox([]),
      runTools: false,
    }),
  };
}

async function open(
  storage: MemoryStorage | ReturnType<ReturnType<typeof createSqliteStorageFixture>['open']>,
  offered: Offered,
  hold = false,
): Promise<Bureau<AgentDefinitions>> {
  const bureau = await createBureau<AgentDefinitions>({
    agents: agents(offered, hold),
    storage,
    durable: true,
    durableOwnership: { ownership: 'none' },
  });
  cleanups.push(async () => bureau.dispose());
  return bureau;
}

const runToolsOf = (names: string[] | undefined): string[] =>
  RUN_TOOLS.filter((name) => names?.includes(name) === true);

/** Starts one run of `agentName`, the way `kind` does, and resolves with its id. */
async function start(
  bureau: Bureau<AgentDefinitions>,
  kind: 'task' | 'fire',
  agentName: string,
): Promise<string> {
  if (kind === 'task') {
    const task = await bureau.tasks.start(agentName, 'Go.');
    return task.id;
  }
  const schedule = await bureau.schedules.create({ agentName, input: 'Go.', spec: '1h' });
  if (schedule === undefined) throw new Error('expected a schedule');
  const fired = await bureau.schedules.runNow(schedule.id);
  if (fired === undefined || fired.outcome === 'skipped') throw new Error('expected a fire');
  return fired.workflowId;
}

it('a child run is offered none, and the claim it recovers from says so', async () => {
  const offered: Offered = new Map();
  const storage = new MemoryStorage();
  const bureau = await open(storage, offered);
  const parent = await bureau.tasks.start('plain', 'Go.');
  const dispatched = await bureau.children.dispatch({
    parentRunId: parent.id,
    agentName: 'without',
    input: 'Go.',
  });
  if (dispatched.outcome !== 'started') throw new Error('expected the child to start');
  await waitForCondition(() => offered.has('without'), 'the child to be asked');

  expect(runToolsOf(offered.get('without'))).toEqual([]);
  const claim = await storage.get(catalogRunRecoveryKey(dispatched.child.childRunId));
  if (claim === null) throw new Error('expected the claim of the child run');
  expect(decode(claim)).toMatchObject({ tools: NOTHING_GRANTED });
});

it('a tried agent is offered none, where another tried one is offered requestHumanInput', async () => {
  // No definition of a tried agent can say `runTools`, so it is put on the agent that is held.
  const createTryAgents = agentTryModule.createTryAgents;
  let without = false;
  const held = spyOn(agentTryModule, 'createTryAgents').mockImplementation(() => {
    const tried = createTryAgents();
    return {
      ...tried,
      hold: (entry) => {
        if (without) Object.defineProperty(entry.agent, 'runTools', { value: false });
        tried.hold(entry);
      },
    };
  });
  const harness = await startFileBureau();
  cleanups.push(() => harness.dispose());
  held.mockRestore();
  const definition = { name: 'Sketch', model: KNOWN_MODEL, instructions: 'You are a sketch.\n' };
  const offeredTo = async (): Promise<string[]> => {
    const asked = harness.observed.length;
    const tried = await harness.bureau.agents.try(definition, 'Go.');
    await waitForCondition(() => harness.observed.length > asked, 'the tried agent to be asked');
    const record = await harness.bureau.internals.taskRegistry.record(tried.taskId);
    if (without) expect(record?.tools).toEqual(NOTHING_GRANTED);
    return runToolsOf([...harness.observed[asked]!.tools]);
  };

  expect(await offeredTo()).toEqual(['requestHumanInput']);
  without = true;
  expect(await offeredTo()).toEqual([]);
});

describe.each(['task', 'fire'] as const)('a %s', (kind) => {
  it('of an agent with runTools: false is offered none of them, and records so', async () => {
    const offered: Offered = new Map();
    const bureau = await open(new MemoryStorage(), offered);
    const runId = await start(bureau, kind, 'without');
    await start(bureau, kind, 'plain');
    await waitForCondition(() => offered.size === 2, 'both agents to be asked');

    expect(runToolsOf(offered.get('without'))).toEqual([]);
    expect(runToolsOf(offered.get('plain'))).toContain('requestHumanInput');
    const record = await bureau.internals.taskRegistry.record(runId);
    expect(record?.tools).toEqual(NOTHING_GRANTED);
  });

  it('is offered none of them when another process recovers it', async () => {
    const database = createSqliteStorageFixture();
    cleanups.push(() => database.dispose());
    const before: Offered = new Map();
    const first = await open(database.open(), before, true);
    await start(first, kind, 'without');
    await start(first, kind, 'plain');
    await waitForCondition(() => before.size === 2, 'both agents to be asked');

    // The first process is left with both calls unanswered, as a crash would leave them.
    const after: Offered = new Map();
    await open(database.open(), after);
    await waitForCondition(() => after.size === 2, 'both agents to be asked again');

    expect(runToolsOf(after.get('without'))).toEqual([]);
    expect(runToolsOf(after.get('plain'))).toEqual(runToolsOf(before.get('plain')));
    expect(runToolsOf(after.get('plain'))).not.toEqual([]);
  });
});
