/**
 * COR-3421 — a schedule’s audit entry names who asked as they were when they called, as its editor
 * does: a caller who changes its actor afterwards changes neither.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { createAgent } from '@lostgradient/operative';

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
    bureauOptions: { workflowSource: createMemoryDefinitionSource('workflow').source },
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

/** The one audit entry of `type` for schedule `id`, once it is written. */
async function entryOf({ bureau }: OpenedBureau, id: string, type: string) {
  const entries = async () => {
    const all = await bureau.internals.auditTrail!.query({ runId: `schedule:${id}` });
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
      const entry = await entryOf(world, id, `schedule.${name}d`);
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
    const entry = await entryOf(world, id, asked.entry);
    expect(entry.principal).toBe(ALICE);
    expect(entry.detail).toMatchObject({ panelUri: PANEL });
  });
});
