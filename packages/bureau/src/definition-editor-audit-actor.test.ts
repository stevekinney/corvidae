/**
 * COR-3421 — the audit entry of a schedule, workflow or hook write names who asked as they were
 * when they called, as its editor does: a caller who changes its actor afterwards changes neither.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { createAgent } from '@lostgradient/operative';

import { auditTrailWorkflowOwnerId } from './audit-trail.ts';
import { newEncryptionKey } from './hooks/hooks.test-support.ts';
import {
  openBureau,
  type OpenedBureau,
} from './http/management/management-fixtures.test-support.ts';
import { ALICE, BOB, workflowDefinition } from './testing/definition-editor-bureau.test-support.ts';
import { createMemoryDefinitionSource } from './testing/memory-definition-source.test-support.ts';

const opened: OpenedBureau[] = [];
afterEach(async () => {
  for (const each of opened.splice(0)) await each.dispose();
});

const agent = (name: string) =>
  createAgent({ name, generate: async () => ({ content: name, toolCalls: [] }) });

/** A Bureau whose storage keeps an audit trail. */
async function open() {
  const each = await openBureau({
    durableHistory: true,
    agents: { writer: agent('writer'), helper: agent('helper') },
    bureauOptions: {
      workflowSource: createMemoryDefinitionSource('workflow').source,
      answerEncryption: { current: await newEncryptionKey() },
      hooks: {},
      webhooks: {
        targets: [],
        fetch: (() => Promise.reject(new Error('no request is made'))) as unknown as typeof fetch,
        sleep: () => Promise.resolve(),
      },
    },
  });
  opened.push(each);
  return each;
}

const schedule = { agentName: 'writer', input: 'x', spec: '1h' };
const PANEL = 'ui://panel/asked';

interface Asked {
  /** The call to make with the actor, answering the schedule it wrote. */
  readonly call: (actor: { principal: string; panelUri: string }) => Promise<string>;
  readonly entry: string;
}

const created = async ({ bureau }: OpenedBureau) => (await bureau.schedules.create(schedule))!.id;

const entryPoints: Record<string, (world: OpenedBureau) => Promise<Asked>> = {
  create: async ({ bureau }) => ({
    entry: 'schedule.created',
    call: async (actor) => (await bureau.schedules.create(schedule, { actor }))!.id,
  }),
  createWorkflow: async ({ bureau }) => {
    await bureau.workflows!.create('digest', workflowDefinition('digest'), { actor: ALICE });
    return {
      entry: 'schedule.created',
      call: async (actor) => {
        const target = { workflowType: 'digest', spec: '1h' };
        return (await bureau.schedules.createWorkflow(target, { actor }))!.id;
      },
    };
  },
  update: async (world) => {
    const id = await created(world);
    return {
      entry: 'schedule.updated',
      call: async (actor) => {
        await world.bureau.schedules.update(id, { spec: '2h', agentName: 'helper' }, { actor });
        return id;
      },
    };
  },
  pause: async (world) => {
    const id = await created(world);
    return {
      entry: 'schedule.paused',
      call: async (actor) => {
        await world.bureau.schedules.pause(id, { actor });
        return id;
      },
    };
  },
  resume: async (world) => {
    const id = await created(world);
    await world.bureau.schedules.pause(id);
    return {
      entry: 'schedule.resumed',
      call: async (actor) => {
        await world.bureau.schedules.resume(id, { actor });
        return id;
      },
    };
  },
  cancel: async (world) => {
    const id = await created(world);
    return {
      entry: 'schedule.cancelled',
      call: async (actor) => {
        await world.bureau.schedules.cancel(id, { actor });
        return id;
      },
    };
  },
};

/** The one audit entry of `type` for `runId`, once it is written. */
async function entryOf({ bureau }: OpenedBureau, runId: string, type: string) {
  const entries = async () => {
    const all = await bureau.internals.auditTrail!.query({ runId });
    return all.filter((entry) => entry.type === type);
  };
  await waitUntil(async () => {
    const found = await entries();
    return found.length > 0;
  });
  const [entry] = await entries();
  return entry!;
}

describe('a schedule’s audit entry', () => {
  it.each(['pause', 'resume'] as const)(
    'names nobody for %s asked by nobody, whatever its options hold afterwards',
    async (name) => {
      const world = await open();
      const id = await created(world);
      if (name === 'resume') await world.bureau.schedules.pause(id);
      const options: { actor?: { principal: string } } = {};
      const pending = world.bureau.schedules[name](id, options);
      options.actor = { principal: BOB };
      await pending;
      const entry = await entryOf(world, `schedule:${id}`, `schedule.${name}d`);
      expect(entry.principal).toBeUndefined();
    },
  );

  it.each(Object.keys(entryPoints))('names who asked %s, as they asked', async (name) => {
    const world = await open();
    const asked = await entryPoints[name]!(world);
    const actor = { principal: ALICE, panelUri: PANEL };
    const pending = asked.call(actor);
    actor.principal = BOB;
    actor.panelUri = 'ui://panel/forged';
    const id = await pending;
    const entry = await entryOf(world, `schedule:${id}`, asked.entry);
    expect(entry.principal).toBe(ALICE);
    expect(entry.detail).toMatchObject({ panelUri: PANEL });
  });
});

interface Written {
  readonly runId: string;
  readonly entry: string;
  /** Makes the call with ALICE, and changes the caller’s object to BOB before it awaits. */
  readonly forged: () => Promise<unknown>;
}

function forging<T extends object>(
  given: T,
  call: (options: T) => Promise<unknown>,
  forge: Partial<T>,
) {
  const pending = call(given);
  Object.assign(given, forge);
  return pending;
}

const workflowRunId = auditTrailWorkflowOwnerId('digest');

/** A workflow `digest` that a third caller saved, and the hash of its file now. */
async function savedWorkflow({ bureau }: OpenedBureau) {
  const workflows = bureau.workflows!;
  await workflows.create('digest', workflowDefinition('digest'), { actor: 'api-key:carol' });
  const hash = async () => (await workflows.get('digest'))!.hash!;
  return { workflows, expectedHash: await hash(), hash };
}

const asActor = (call: (context: { actor: string }) => Promise<unknown>) => () =>
  forging({ actor: ALICE }, call, { actor: BOB });

const workflowWrites: Record<string, (world: OpenedBureau) => Promise<Written>> = {
  create: async ({ bureau }) => ({
    runId: workflowRunId,
    entry: 'workflow.created',
    forged: asActor((context) =>
      bureau.workflows!.create('digest', workflowDefinition('digest'), context),
    ),
  }),
  update: async (world) => {
    const { workflows, expectedHash } = await savedWorkflow(world);
    return {
      runId: workflowRunId,
      entry: 'workflow.updated',
      forged: () =>
        forging(
          { actor: ALICE, expectedHash },
          (options) => workflows.update('digest', workflowDefinition('digest', 'Again'), options),
          { actor: BOB },
        ),
    };
  },
  pause: async (world) => {
    const { workflows, expectedHash } = await savedWorkflow(world);
    return {
      runId: workflowRunId,
      entry: 'workflow.paused',
      forged: () =>
        forging({ actor: ALICE, expectedHash }, (guard) => workflows.pause('digest', guard), {
          actor: BOB,
        }),
    };
  },
  resume: async (world) => {
    const { workflows, expectedHash, hash } = await savedWorkflow(world);
    await workflows.pause('digest', { expectedHash });
    const paused = await hash();
    return {
      runId: workflowRunId,
      entry: 'workflow.resumed',
      forged: () =>
        forging(
          { actor: ALICE, expectedHash: paused },
          (guard) => workflows.resume('digest', guard),
          { actor: BOB },
        ),
    };
  },
  delete: async (world) => {
    const { workflows, expectedHash } = await savedWorkflow(world);
    return {
      runId: workflowRunId,
      entry: 'workflow.deleted',
      forged: () =>
        forging({ actor: ALICE, expectedHash }, (guard) => workflows.delete('digest', guard), {
          actor: BOB,
        }),
    };
  },
};

async function savedHook({ bureau }: OpenedBureau) {
  const { id } = await bureau.hooks!.create({
    action: { type: 'webhook', url: 'https://receiver.example/hook' },
    events: ['run.settled'],
    principal: 'api-key:carol',
  });
  return id;
}

const hookWrites: Record<string, (world: OpenedBureau) => Promise<Written>> = {
  delete: async (world) => {
    const id = await savedHook(world);
    return {
      runId: `hook:${id}`,
      entry: 'hook.deleted',
      forged: () =>
        forging({ principal: ALICE }, (options) => world.bureau.hooks!.delete(id, options), {
          principal: BOB,
        }),
    };
  },
  test: async (world) => {
    const id = await savedHook(world);
    return {
      runId: `hook:${id}`,
      entry: 'hook.tested',
      forged: () =>
        forging({ principal: ALICE }, (options) => world.bureau.hooks!.test(id, options), {
          principal: BOB,
        }),
    };
  },
};

describe.each([
  ['workflow', workflowWrites],
  ['hook', hookWrites],
])('a %s’s audit entry', (_kind, writes) => {
  it.each(Object.keys(writes))('names who asked %s, as they asked', async (name) => {
    const world = await open();
    const written = await writes[name]!(world);
    await written.forged();
    const entry = await entryOf(world, written.runId, written.entry);
    expect(entry.principal).toBe(ALICE);
  });
});
