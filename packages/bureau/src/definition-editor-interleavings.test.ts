/**
 * COR-3421 — another hand writing between a definition's commit and its editor's record, a write
 * that fails, and content made again after a stop: none of them names the wrong person.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { MemoryStorage } from '@lostgradient/storage';
import { encode, KEYS } from '@lostgradient/weft';

import { HOOK_KEY_PREFIX } from './hooks/hook-store.ts';
import { harness } from './hooks/hooks-reactions.test-support.ts';
import { storedScheduleState } from './schedule-editor.ts';
import { createTemporalBureauExecution } from './temporal/driver.ts';
import { createFakeTemporal } from './temporal/fake-temporal.test-support.ts';
import {
  agentDefinition,
  ALICE,
  BOB,
  DEPLOYMENT,
  EDITOR_KEYS,
  type EditorWorld,
  openEditorWorld,
  person,
  UNKNOWN,
  workflowDefinition,
} from './testing/definition-editor-bureau.test-support.ts';
import { createMemoryDefinitionSource } from './testing/memory-definition-source.test-support.ts';

const worlds: EditorWorld[] = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

const hookInput = {
  action: { type: 'webhook' as const, url: 'https://receiver.example/hook' },
  events: ['run.settled'],
};

/** Runs `around` in place of the next guarded write of the stored hook `id`, once. */
function onHookWrite(
  world: EditorWorld,
  id: string,
  around: (commit: () => Promise<boolean>) => Promise<boolean>,
) {
  const { storage } = world;
  const batch = storage.conditionalBatch.bind(storage);
  storage.conditionalBatch = async (...parameters) => {
    const [conditions] = parameters;
    if (!conditions.some(({ key }) => key === `${HOOK_KEY_PREFIX}${id}`)) {
      return batch(...parameters);
    }
    storage.conditionalBatch = batch;
    return around(() => batch(...parameters));
  };
}

/** A source whose next write is followed, before it returns, by another hand’s. */
function overwritten<TKind extends 'agent' | 'workflow'>(kind: TKind) {
  const memory = createMemoryDefinitionSource(kind, kind === 'agent' ? { tools: {} } : {});
  let next: ((text: string) => string) | undefined;
  const source: typeof memory.source = {
    ...memory.source,
    write: async (...parameters: Parameters<typeof memory.source.write>) => {
      const written = await memory.source.write(...parameters);
      const change = next;
      next = undefined;
      if (change !== undefined) memory.set(parameters[0], change(memory.text(parameters[0])!));
      return written;
    },
  };
  return {
    ...memory,
    source,
    overwriteNext: (change: (text: string) => string) => (next = change),
  };
}

describe('another hand between a commit and its editor', () => {
  it('leaves no editor on a schedule', async () => {
    const world = await start();
    const { bureau } = world;
    const summary = await bureau.schedules.create(
      { agentName: 'writer', input: 'x', spec: '1h' },
      { actor: { principal: ALICE } },
    );
    const engine = bureau.durableEngine()!;
    const update = engine.updateSchedule.bind(engine);
    engine.updateSchedule = async (...parameters) => {
      await update(...parameters);
      await update(parameters[0], '0 * * * *');
    };
    await bureau.schedules.update(summary!.id, { spec: '2h' }, { actor: { principal: BOB } });
    expect(await world.editorOf({ kind: 'schedule', id: summary!.id })).toEqual(UNKNOWN);
    expect(await storedScheduleState(engine, summary!.id)).toMatchObject({ revision: 3 });
  });

  it('leaves no editor on a hook', async () => {
    const world = await start();
    const hook = await world.bureau.hooks!.create({ ...hookInput, principal: ALICE });
    const { storage } = world;
    const key = `${HOOK_KEY_PREFIX}${hook.id}`;
    onHookWrite(world, hook.id, async (commit) => {
      const committed = await commit();
      const stored = JSON.parse(new TextDecoder().decode((await storage.get(key))!)) as object;
      const other = { ...stored, events: ['run.completed'], revision: 3 };
      await storage.put(key, new TextEncoder().encode(JSON.stringify(other)));
      return committed;
    });
    await world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB });
    expect(await world.editorOf({ kind: 'hook', id: hook.id })).toEqual(UNKNOWN);
  });

  it('leaves no editor on an agent', async () => {
    const agentSource = overwritten('agent');
    const world = await start({ agentSource });
    agentSource.overwriteNext((text) => `${text}Theirs.\n`);
    await world.bureau.agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    expect(await world.editorOf({ kind: 'agent', id: 'researcher' })).toEqual(UNKNOWN);
  });

  it('leaves no editor on a workflow', async () => {
    const workflowSource = overwritten('workflow');
    const world = await start({ workflowSource });
    workflowSource.overwriteNext((text) => text.replace('Write the digest', 'Theirs'));
    await world.bureau.workflows!.create('digest', workflowDefinition('digest'), { actor: ALICE });
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(UNKNOWN);
  });
});

describe('a write that fails', () => {
  it('keeps the editor a hook had', async () => {
    const world = await start();
    const hook = await world.bureau.hooks!.create({ ...hookInput, principal: ALICE });
    onHookWrite(world, hook.id, () => Promise.reject(new Error('the storage failed')));
    const refused = await rejectionOf(
      world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB }),
    );
    expect(refused).toBeInstanceOf(Error);
    expect(await world.editorOf({ kind: 'hook', id: hook.id })).toEqual(person(ALICE));
  });
});

describe('content made again after a stop', () => {
  it('does not name the first maker of an agent removed by hand', async () => {
    const world = await start();
    await world.bureau.agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    world.agentSource.remove('researcher');
    world.stopRecording();
    await world.bureau.agents.create('researcher', agentDefinition(), { savedBy: BOB });
    expect(await world.editorOf({ kind: 'agent', id: 'researcher' })).toEqual(UNKNOWN);
  });

  it('does not name the first maker of a workflow removed while the Bureau was down', async () => {
    const first = await start();
    const definition = workflowDefinition('digest');
    await first.bureau.workflows!.create('digest', definition, { actor: ALICE });
    const { storage, workflowSource } = first;
    await first.dispose();
    worlds.length = 0;
    workflowSource.remove('digest');
    const world = await start({ storage, workflowSource });
    world.stopRecording();
    await world.bureau.workflows!.create('digest', definition, { actor: BOB });
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(UNKNOWN);
  });

  it('does not name the maker of a workflow removed and put back by hand', async () => {
    const world = await start();
    const workflows = world.bureau.workflows!;
    await workflows.create('digest', workflowDefinition('digest'), { actor: ALICE });
    const text = world.workflowSource.text('digest')!;
    world.workflowSource.remove('digest');
    await workflows.refresh();
    world.workflowSource.set('digest', text);
    await workflows.refresh();
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(UNKNOWN);
  });

  it('does not name the maker of an agent removed and put back by hand', async () => {
    const world = await start();
    const { agents } = world.bureau;
    await agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    const text = world.agentSource.text('researcher')!;
    world.agentSource.remove('researcher');
    await agents.refresh();
    world.agentSource.set('researcher', text);
    await agents.refresh();
    expect(await world.editorOf({ kind: 'agent', id: 'researcher' })).toEqual(UNKNOWN);
  });
});

describe('a workflow file’s schedule', () => {
  it.each([
    { cronExpression: '0 * * * *', intervalMs: undefined },
    { jitterMs: 1_000 },
    { pinnedRevision: 'other' },
    { revisionPolicy: 'pinned' },
  ])('reads unknown after another hand changes the stored %o', async (change) => {
    const world = await start();
    const { bureau } = world;
    await bureau.workflows!.create('digest', workflowDefinition('digest'), { actor: ALICE });
    const page = await bureau.schedules.list();
    const { id } = page!.items.find((item) => item.id.startsWith('bureau-workflow-schedule:'))!;
    expect(await world.editorOf({ kind: 'schedule', id })).toEqual(person(ALICE));
    const engine = bureau.durableEngine()!;
    const state = await storedScheduleState(engine, id);
    await engine.storage.put(KEYS.schedule(id), encode({ ...state, ...change }));
    expect(await world.editorOf({ kind: 'schedule', id })).toEqual(UNKNOWN);
  });
});

/** A source that reports, at each delete, the editor records still stored; it can refuse one. */
function watched<TKind extends 'agent' | 'workflow'>(kind: TKind, stored: () => Promise<string[]>) {
  const memory = createMemoryDefinitionSource(kind, kind === 'agent' ? { tools: {} } : {});
  const deletes: string[][] = [];
  let refusing = false;
  const source: typeof memory.source = {
    ...memory.source,
    delete: async (...parameters: Parameters<typeof memory.source.delete>) => {
      deletes.push(await stored());
      if (refusing) {
        refusing = false;
        throw new Error('the delete failed');
      }
      return memory.source.delete(...parameters);
    },
  };
  return { ...memory, source, deletes, refuseNext: () => (refusing = true) };
}

describe('deleting a file', () => {
  const stored = (kind: string) => (storage: MemoryStorage) => () =>
    Array.fromAsync(storage.scan(`${EDITOR_KEYS}${kind}:`), ([key]) => key);

  it('drops an agent’s editor before the file goes, and keeps it when it stays', async () => {
    const storage = new MemoryStorage();
    const agentSource = watched('agent', stored('agent')(storage));
    const world = await start({ storage, agentSource });
    const { agents } = world.bureau;
    await agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    const expectedHash = (await agents.detail('researcher'))!.definitionHash!;
    agentSource.refuseNext();
    const refused = await rejectionOf(agents.delete('researcher', { expectedHash }));
    expect(refused).toBeInstanceOf(Error);
    expect(await world.editorOf({ kind: 'agent', id: 'researcher' })).toEqual(person(ALICE));
    await agents.delete('researcher', { expectedHash });
    expect(agentSource.deletes).toEqual([[], []]);
  });

  it('drops a workflow’s editor before the file goes, and keeps it when it stays', async () => {
    const storage = new MemoryStorage();
    const workflowSource = watched('workflow', stored('workflow')(storage));
    const world = await start({ storage, workflowSource });
    const workflows = world.bureau.workflows!;
    await workflows.create('digest', workflowDefinition('digest'), { actor: ALICE });
    const expectedHash = (await workflows.get('digest'))!.hash!;
    workflowSource.refuseNext();
    const refused = await rejectionOf(workflows.delete('digest', { expectedHash }));
    expect(refused).toBeInstanceOf(Error);
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(person(ALICE));
    await workflows.delete('digest', { expectedHash });
    expect(workflowSource.deletes).toEqual([[], []]);
  });
});

describe('content changed back after stops', () => {
  it('names nobody for a hook', async () => {
    const world = await start();
    const hooks = world.bureau.hooks!;
    const hook = await hooks.create({ ...hookInput, principal: ALICE });
    world.stopRecording();
    await hooks.update(hook.id, { events: ['run.error'], principal: BOB });
    await hooks.update(hook.id, { events: hookInput.events, principal: BOB });
    expect(await world.editorOf({ kind: 'hook', id: hook.id })).toEqual(UNKNOWN);
  });
});

describe('a schedule that fired', () => {
  it('answers for the input the run received until the schedule is edited', async () => {
    const world = await start();
    const { bureau } = world;
    const summary = await bureau.schedules.create(
      { agentName: 'writer', input: 'check in', spec: '1h' },
      { actor: { principal: ALICE } },
    );
    await bureau.maintain(summary!.nextFireAt!);
    const engine = bureau.durableEngine()!;
    let firedId: string | undefined;
    await waitUntil(async () => {
      const listed = await engine.list();
      firedId = listed.items.find((item) => item.type === 'agentRun')?.id;
      return firedId !== undefined;
    });
    const firedInput = (await engine.get(firedId!))!.input;
    const read = () => world.editorOf({ kind: 'schedule', id: summary!.id, firedInput });
    expect(await read()).toEqual(person(ALICE));
    const other = { spec: '1h', input: 'other' };
    await bureau.schedules.update(summary!.id, other, { actor: { principal: BOB } });
    expect(await read()).toEqual(UNKNOWN);
  });
});

describe('a schedule the execution engine runs', () => {
  it('reads unknown', async () => {
    const execution = createTemporalBureauExecution({
      client: createFakeTemporal().client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const world = await start({ overrides: { execution, id: 'temporal-bureau' } });
    const created = await world.bureau.schedules.create(
      { agentName: 'writer', input: 'x', spec: '1h' },
      { actor: { principal: ALICE } },
    );
    expect(created).toBeDefined();
    expect(await world.editorOf({ kind: 'schedule', id: created!.id })).toEqual(UNKNOWN);
  });
});

describe('a namespaced name in the owner’s own files', () => {
  it('is nobody’s, not the deployment’s', async () => {
    const workflowSource = createMemoryDefinitionSource('workflow', {});
    workflowSource.set('linear:triager', JSON.stringify(workflowDefinition('linear:triager')));
    const world = await start({ workflowSource });
    const listed = await world.bureau.workflows!.get('linear:triager');
    // Only a plugin’s layer may hold such a name, which is why one that loads is the plugin’s.
    expect(listed?.state).toBe('invalid');
    expect(await world.editorOf({ kind: 'workflow', id: 'linear:triager' })).toEqual(UNKNOWN);
  });
});

describe('a default hook', () => {
  it('reads as the deployment’s', async () => {
    const hooks = harness();
    const [hook] = await hooks.hooks.reconcileDeclared('slack', [
      {
        name: 'Post',
        events: ['run.settled'],
        reaction: 'post-message',
        configuration: { channel: 'o' },
      },
    ]);
    expect(await hooks.created.editorOf(hook!.id)).toEqual(DEPLOYMENT);
  });
});
