/**
 * COR-3421 — who last edited a hook, an agent and a workflow, one row for each write path.
 */
import { sha256HexSync } from '@lostgradient/cryptography';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { workflow } from '@lostgradient/weft';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import { definitionEditorKey } from './definition-editor.ts';
import { HOOK_KEY_PREFIX } from './hooks/hook-store.ts';
import { agentFileDirectory } from './sources/agent-file-directory.ts';
import { layeredAgentSource, layeredWorkflowSource } from './sources/layered-source.ts';
import { pluginLayer } from './sources/plugin-layer.ts';
import { createMemoryDefinitionSource } from './testing/memory-definition-source.test-support.ts';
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

const worlds: EditorWorld[] = [];
const directories: string[] = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

const hookInput = {
  action: { type: 'webhook' as const, url: 'https://receiver.example/hook' },
  events: ['run.settled'],
};

describe('each write path of a hook', () => {
  const editorOf = (world: EditorWorld, id: string) => world.editorOf({ kind: 'hook', id });
  const create = (world: EditorWorld, principal?: string) =>
    world.bureau.hooks!.create({
      ...hookInput,
      ...(principal === undefined ? {} : { principal }),
    });

  it('names the caller who created it', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    expect(await editorOf(world, hook.id)).toEqual(person(ALICE));
  });

  it('reads unknown when nobody in particular created it', async () => {
    const world = await start();
    const { id } = await create(world);
    expect(await editorOf(world, id)).toEqual(UNKNOWN);
    expect(await editorOf(world, 'none')).toEqual(UNKNOWN);
  });

  it('takes nothing a caller puts in the body for the editor', async () => {
    const world = await start();
    const forged = { ...hookInput, name: 'mine', editor: person(BOB), savedBy: BOB };
    const hook = await world.bureau.hooks!.create(forged);
    expect(await editorOf(world, hook.id)).toEqual(UNKNOWN);
  });

  it('names whoever changed what it does, and keeps them through a label or a switch', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    await world.bureau.hooks!.update(hook.id, { name: 'label', principal: BOB });
    await world.bureau.hooks!.update(hook.id, { enabled: false, principal: BOB });
    expect(await editorOf(world, hook.id)).toEqual(person(ALICE));
    await world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB });
    expect(await editorOf(world, hook.id)).toEqual(person(BOB));
  });

  it('names the duplicator of a copy', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    const copy = await world.bureau.hooks!.duplicate(hook.id, { principal: BOB });
    expect(await editorOf(world, copy!.id)).toEqual(person(BOB));
    expect(await editorOf(world, hook.id)).toEqual(person(ALICE));
  });

  it('answers for a revision only while it is the hook’s', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    const pinned = () => world.editorOf({ kind: 'hook', id: hook.id, revision: hook.revision });
    expect(await pinned()).toEqual(person(ALICE));
    await world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB });
    expect(await pinned()).toEqual(UNKNOWN);
  });

  it('forgets a deleted hook', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    await world.bureau.hooks!.delete(hook.id);
    expect(await world.storage.get(definitionEditorKey('hook', hook.id))).toBeNull();
    expect(await editorOf(world, hook.id)).toEqual(UNKNOWN);
  });

  it('keeps the editor when a newer release’s field is carried forward, and drops it on a changed action', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    const key = `${HOOK_KEY_PREFIX}${hook.id}`;
    const stored = JSON.parse(new TextDecoder().decode((await world.storage.get(key))!)) as Record<
      string,
      unknown
    >;
    const put = (record: unknown) =>
      world.storage.put(key, new TextEncoder().encode(JSON.stringify(record)));
    await put({ ...stored, revision: hook.revision + 1 });
    expect(await editorOf(world, hook.id)).toEqual(person(ALICE));
    const elsewhere = 'https://elsewhere.example/';
    await put({ ...stored, url: elsewhere, action: { type: 'webhook', url: elsewhere } });
    expect(await editorOf(world, hook.id)).toEqual(UNKNOWN);
    // Each field that decides what it does or when, and one this release does not know.
    for (const changed of [
      { events: ['run.error'] },
      { scope: { kind: 'agent', id: 'writer' }, version: 2 },
      { addedLater: true },
    ]) {
      await put({ ...stored, ...changed });
      expect([changed, await editorOf(world, hook.id)]).toEqual([changed, UNKNOWN]);
    }
    for (const changed of [{ name: 'label' }, { enabled: false }, { updatedAt: 1 }]) {
      await put({ ...stored, ...changed });
      expect([changed, await editorOf(world, hook.id)]).toEqual([changed, person(ALICE)]);
    }
  });

  it('leaves no editor when it stops between the hook’s write and the editor’s', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    world.stopRecording();
    await world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB });
    expect(await editorOf(world, hook.id)).toEqual(UNKNOWN);
    const made = await create(world, BOB);
    expect(await editorOf(world, made.id)).toEqual(UNKNOWN);
  });

  it('keeps the editor of a hook whose update was refused', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    const refused = await rejectionOf(
      world.bureau.hooks!.update(hook.id, {
        events: ['run.error'],
        expectedRevision: 99,
        principal: BOB,
      }),
    );
    expect(refused).toBeInstanceOf(Error);
    expect(await editorOf(world, hook.id)).toEqual(person(ALICE));
  });

  it('leaves the editor of whichever of two edits committed', async () => {
    const world = await start();
    const hook = await create(world, ALICE);
    await Promise.allSettled([
      world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: ALICE }),
      world.bureau.hooks!.update(hook.id, { events: ['run.completed'], principal: BOB }),
    ]);
    const current = await world.bureau.hooks!.get(hook.id);
    const winner = current!.events.includes('run.error') ? ALICE : BOB;
    expect(await editorOf(world, hook.id)).toEqual(person(winner));
  });
});

describe('what a caller can read', () => {
  /** An answer without what differs between any two definitions. */
  const shape = (answer: unknown) =>
    JSON.stringify(answer, (key, value: unknown) =>
      ['id', 'createdAt', 'updatedAt', 'nextFireAt'].includes(key) ? undefined : value,
    );

  it('answers for a schedule and a hook as it did before editors were recorded', async () => {
    const world = await start();
    const { bureau } = world;
    const make = async () => {
      const schedule = await bureau.schedules.create(
        { agentName: 'writer', input: 'x', spec: '1h' },
        { actor: { principal: ALICE } },
      );
      const hook = await bureau.hooks!.create({ ...hookInput, principal: ALICE });
      return {
        schedule: await bureau.schedules.get(schedule!.id),
        hook: await bureau.hooks!.get(hook.id),
      };
    };
    const recorded = await make();
    // Somebody other than the owner edits, and no read says who.
    const [scheduleId, hookId] = [recorded.schedule!.id, recorded.hook!.id];
    const bob = { actor: { principal: BOB } };
    await bureau.schedules.update(scheduleId, { spec: '2h' }, bob);
    await bureau.hooks!.update(hookId, { events: ['run.error'], principal: BOB });
    const read = [
      await bureau.schedules.get(scheduleId),
      await bureau.schedules.list(),
      await bureau.hooks!.get(hookId),
      await bureau.hooks!.list(),
    ];
    expect(await world.editorOf({ kind: 'schedule', id: scheduleId })).toEqual(person(BOB));
    expect(await world.editorOf({ kind: 'hook', id: hookId })).toEqual(person(BOB));
    expect(JSON.stringify(read)).not.toContain(BOB);
    const edited = { schedule: read[0], hook: read[2] };
    world.stopRecording();
    const unrecorded = await make();
    await bureau.schedules.update(unrecorded.schedule!.id, { spec: '2h' }, bob);
    await bureau.hooks!.update(unrecorded.hook!.id, { events: ['run.error'], principal: BOB });
    const plain = {
      schedule: await bureau.schedules.get(unrecorded.schedule!.id),
      hook: await bureau.hooks!.get(unrecorded.hook!.id),
    };
    expect(await world.editorOf({ kind: 'hook', id: unrecorded.hook!.id })).toEqual(UNKNOWN);
    expect(shape(edited.schedule)).toBe(shape(plain.schedule));
    expect(shape(edited.hook)).toBe(shape(plain.hook));
    const audit = await bureau.internals.auditTrail?.query({});
    expect(JSON.stringify(audit ?? [])).not.toContain('"by":');
  });
});

describe('definitions with no readable editor record', () => {
  it.each([
    ['written before editors were recorded', undefined],
    ['with a truncated record', '{"version":1,"digest":'],
    ['with a newer release’s record', '{"version":2,"digest":"d","editor":{"by":"team"}}'],
  ])('loads and reads unknown, %s', async (_name, replacement) => {
    const first = await start();
    const { bureau } = first;
    // Every one of these stores a `savedBy` or an `actor` naming alice beside it.
    await bureau.agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    await bureau.agents.overrides.save(
      'writer',
      { instructions: 'Be bold.' },
      { expectedHash: (await bureau.agents.overrides.get('writer'))!.hash, savedBy: ALICE },
    );
    await bureau.workflows!.create('digest', workflowDefinition('digest'), { actor: ALICE });
    const hook = await bureau.hooks!.create({ ...hookInput, principal: ALICE });
    const schedule = await bureau.schedules.create(
      { agentName: 'writer', input: 'x', spec: '1h' },
      { actor: { principal: ALICE } },
    );
    const references = [
      { kind: 'agent', id: 'researcher' },
      { kind: 'agent', id: 'writer' },
      { kind: 'workflow', id: 'digest' },
      { kind: 'hook', id: hook.id },
      { kind: 'schedule', id: schedule!.id },
    ] as const;
    const keys: string[] = [];
    for await (const [key] of first.storage.scan(EDITOR_KEYS)) keys.push(key);
    expect(keys).toHaveLength(references.length);
    for (const key of keys) {
      if (replacement === undefined) await first.storage.delete(key);
      else await first.storage.put(key, new TextEncoder().encode(replacement));
    }

    const again = await start({
      storage: first.storage,
      agentSource: first.agentSource,
      workflowSource: first.workflowSource,
    });
    expect(await again.bureau.agents.detail('researcher')).toMatchObject({ state: 'ready' });
    expect(await again.bureau.workflows!.get('digest')).toMatchObject({ state: 'ready' });
    expect(await again.bureau.hooks!.get(hook.id)).toMatchObject({ enabled: true });
    expect(await again.bureau.schedules.get(schedule!.id)).toMatchObject({ status: 'active' });
    for (const reference of references) {
      expect([reference.id, await again.editorOf(reference)]).toEqual([reference.id, UNKNOWN]);
    }
  });
});

describe('each write path of a file agent', () => {
  const editorOf = (world: EditorWorld, id = 'researcher') => world.editorOf({ kind: 'agent', id });
  const hashOf = async (world: EditorWorld, id = 'researcher') =>
    (await world.bureau.agents.detail(id))!.definitionHash!;
  const create = (world: EditorWorld, savedBy?: string, id = 'researcher') =>
    world.bureau.agents.create(id, agentDefinition(), { savedBy });

  it('names the caller who created it', async () => {
    const world = await start();
    await create(world, ALICE);
    expect(await editorOf(world)).toEqual(person(ALICE));
  });

  it('names the run whose tool wrote it', async () => {
    const world = await start();
    await create(world, 'agent-run:run-7');
    expect(await editorOf(world)).toEqual({ by: 'agent-run', runId: 'run-7' });
  });

  it('reads unknown when written by nobody in particular', async () => {
    const world = await start();
    await create(world);
    expect(await editorOf(world)).toEqual(UNKNOWN);
    expect(await editorOf(world, 'none')).toEqual(UNKNOWN);
  });

  it('takes nothing from the file’s front matter', async () => {
    const world = await start();
    world.agentSource.set(
      'researcher',
      `---\nmodel: ${agentDefinition().model}\nsavedBy: ${BOB}\neditor: ${BOB}\n---\nHi.\n`,
    );
    await world.bureau.agents.refresh();
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('names whoever updated it, and keeps them through an update that changes nothing', async () => {
    const world = await start();
    await create(world, ALICE);
    await world.bureau.agents.update('researcher', agentDefinition('Be bold.\n'), {
      expectedHash: await hashOf(world),
      savedBy: BOB,
    });
    expect(await editorOf(world)).toEqual(person(BOB));
    await world.bureau.agents.update('researcher', agentDefinition('Be bold.\n'), {
      expectedHash: await hashOf(world),
      savedBy: ALICE,
    });
    expect(await editorOf(world)).toEqual(person(BOB));
  });

  it('reads unknown after the file is changed on disk', async () => {
    const world = await start();
    await create(world, ALICE);
    world.agentSource.set('researcher', `${world.agentSource.text('researcher')!}More.\n`);
    await world.bureau.agents.refresh();
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('answers for an earlier revision', async () => {
    const world = await start();
    await create(world, ALICE);
    const first = (await world.bureau.agents.detail('researcher'))!.definitionRevision!;
    await world.bureau.agents.update('researcher', agentDefinition('Be bold.\n'), {
      expectedHash: await hashOf(world),
      savedBy: BOB,
    });
    const answer = await world.editorOf({ kind: 'agent', id: 'researcher', revision: first });
    expect(answer).toEqual(person(ALICE));
    expect(
      await world.editorOf({ kind: 'agent', id: 'researcher', revision: first, hash: 'other' }),
    ).toEqual(UNKNOWN);
  });

  it('reads a plugin’s agent as the deployment’s, and its copy as the duplicator’s', async () => {
    const owner = createMemoryDefinitionSource('agent', { tools: {} });
    const plugin = createMemoryDefinitionSource('agent', { tools: {} });
    plugin.set('triager', `---\nmodel: ${agentDefinition().model}\n---\nSort them.\n`);
    const source = layeredAgentSource([owner.source, pluginLayer(plugin.source, 'linear')]);
    const world = await start({ agentSource: { ...owner, source } });
    expect(await editorOf(world, 'linear:triager')).toEqual(DEPLOYMENT);
    const copy = await world.bureau.agents.duplicate('linear:triager', { savedBy: BOB });
    expect(await editorOf(world, copy.id)).toEqual(person(BOB));
  });

  it('names whoever added a reference', async () => {
    // Only the directory source writes a reference document.
    const directory = await mkdtemp(join(tmpdir(), 'bureau-editor-'));
    directories.push(directory);
    const memory = createMemoryDefinitionSource('agent', { tools: {} });
    const source = agentFileDirectory(directory, { tools: {} });
    const world = await start({ agentSource: { ...memory, source } });
    await create(world, ALICE);
    await world.bureau.agents.addReference('researcher', 'style.md', 'Be brief.\n', {
      expectedHash: await hashOf(world),
      savedBy: BOB,
    });
    expect(await editorOf(world)).toEqual(person(BOB));
  });

  it('reads unknown after a referenced document changes under it', async () => {
    const world = await start();
    world.agentSource.setSibling('style.md', 'Be brief.\n');
    await world.bureau.agents.create(
      'researcher',
      { ...agentDefinition(), references: ['style.md'] },
      {
        savedBy: ALICE,
        expectedReferences: [{ path: 'style.md', digest: sha256HexSync('Be brief.\n') }],
      },
    );
    expect(await editorOf(world)).toEqual(person(ALICE));
    world.agentSource.setSibling('style.md', 'Be long.\n');
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('names whoever restored a version', async () => {
    const world = await start();
    await create(world, ALICE);
    const first = (await world.bureau.agents.detail('researcher'))!.definitionRevision!;
    await world.bureau.agents.update('researcher', agentDefinition('Be bold.\n'), {
      expectedHash: await hashOf(world),
      savedBy: ALICE,
    });
    await world.bureau.agents.versions.restore('researcher', first, {
      expectedHash: await hashOf(world),
      savedBy: BOB,
    });
    expect(await editorOf(world)).toEqual(person(BOB));
  });

  it('names the second creator of identical content made again', async () => {
    const world = await start();
    await create(world, ALICE);
    await world.bureau.agents.delete('researcher', { expectedHash: await hashOf(world) });
    await create(world, BOB);
    expect(await editorOf(world)).toEqual(person(BOB));
  });

  it('forgets a file removed by hand, so the same content put back is nobody’s', async () => {
    const world = await start();
    await create(world, ALICE);
    const text = world.agentSource.text('researcher')!;
    world.agentSource.remove('researcher');
    await world.bureau.agents.refresh();
    await waitUntil(
      async () => (await world.storage.get(definitionEditorKey('agent', 'researcher', 1))) === null,
    );
    world.agentSource.set('researcher', text);
    await world.bureau.agents.refresh();
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('leaves no editor when it stops between the file’s write and the editor’s', async () => {
    const world = await start();
    await create(world, ALICE);
    world.stopRecording();
    await world.bureau.agents.update('researcher', agentDefinition('Be bold.\n'), {
      expectedHash: await hashOf(world),
      savedBy: BOB,
    });
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('keeps the winner of two saves at once', async () => {
    const world = await start();
    await create(world, ALICE);
    const expectedHash = await hashOf(world);
    const results = await Promise.allSettled(
      [ALICE, BOB].map((savedBy) =>
        world.bureau.agents.update('researcher', agentDefinition(`By ${savedBy}.\n`), {
          expectedHash,
          savedBy,
        }),
      ),
    );
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    const winner = world.agentSource.text('researcher')!.includes(`By ${ALICE}.`) ? ALICE : BOB;
    expect(await editorOf(world)).toEqual(person(winner));
  });
});

describe('each write path of a code agent', () => {
  const editorOf = (world: EditorWorld) => world.editorOf({ kind: 'agent', id: 'writer' });
  const current = async (world: EditorWorld) =>
    (await world.bureau.agents.overrides.get('writer'))!;
  const save = async (world: EditorWorld, instructions: string, savedBy?: string) => {
    const { hash } = await current(world);
    return world.bureau.agents.overrides.save(
      'writer',
      { instructions },
      { expectedHash: hash, savedBy },
    );
  };

  it('is the deployment’s until somebody changes it', async () => {
    const world = await start();
    expect(await editorOf(world)).toEqual(DEPLOYMENT);
  });

  it('names whoever overrode it, and keeps them through a save that changes nothing', async () => {
    const world = await start();
    await save(world, 'Be bold.', ALICE);
    await save(world, 'Be bold.', BOB);
    expect(await editorOf(world)).toEqual(person(ALICE));
  });

  it('names whoever restored a version', async () => {
    const world = await start();
    const first = await save(world, 'One.', ALICE);
    await save(world, 'Two.', ALICE);
    const { hash } = await current(world);
    await world.bureau.agents.overrides.restore('writer', first.version!, {
      expectedHash: hash,
      savedBy: BOB,
    });
    expect(await editorOf(world)).toEqual(person(BOB));
    const pinned = await world.editorOf({ kind: 'agent', id: 'writer', revision: first.version! });
    expect(pinned).toEqual(person(ALICE));
  });

  it('leaves no editor when it stops between the override’s write and the editor’s', async () => {
    const world = await start();
    const { overrides } = world.bureau.agents;
    world.stopRecording();
    const { hash } = (await overrides.get('writer'))!;
    await overrides.save(
      'writer',
      { instructions: 'Be bold.' },
      { expectedHash: hash, savedBy: ALICE },
    );
    expect(await world.editorOf({ kind: 'agent', id: 'writer' })).toEqual(UNKNOWN);
  });

  it('reads unknown when nobody in particular overrode it', async () => {
    const world = await start();
    await save(world, 'Be bold.');
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });
});

describe('each write path of a workflow', () => {
  const editorOf = (world: EditorWorld, id = 'digest') => world.editorOf({ kind: 'workflow', id });
  const create = (world: EditorWorld, actor?: string, message?: string) =>
    world.bureau.workflows!.create('digest', workflowDefinition('digest', message), { actor });
  const hashOf = async (world: EditorWorld) => (await world.bureau.workflows!.get('digest'))!.hash!;
  const update = async (world: EditorWorld, message: string, actor?: string) =>
    world.bureau.workflows!.update('digest', workflowDefinition('digest', message), {
      expectedHash: await hashOf(world),
      actor,
    });

  it('names the caller who created it', async () => {
    const world = await start();
    await create(world, ALICE);
    expect(await editorOf(world)).toEqual(person(ALICE));
  });

  it('names the run whose tool wrote it', async () => {
    const world = await start();
    await create(world, 'agent-run:run-7');
    expect(await editorOf(world)).toEqual({ by: 'agent-run', runId: 'run-7' });
  });

  it('reads unknown when written by nobody in particular, or not there', async () => {
    const world = await start();
    await create(world);
    expect(await editorOf(world)).toEqual(UNKNOWN);
    expect(await editorOf(world, 'none')).toEqual(UNKNOWN);
  });

  it('answers for a pinned version: unknown for one nobody saved, the saver for a saved one', async () => {
    const world = await start();
    const version = () => world.bureau.workflows!.list()[0]!.version!;
    const pinned = (workflowVersion: string) =>
      world.editorOf({ kind: 'workflow', id: 'digest', workflowVersion });
    // Put there by hand: it registers as a version, and no write of Bureau's made it.
    world.workflowSource.set('digest', JSON.stringify(workflowDefinition('digest', 'By hand')));
    await world.bureau.workflows!.refresh();
    const byHand = version();
    expect(await pinned(byHand)).toEqual(UNKNOWN);

    await update(world, 'By Alice', ALICE);
    expect(version()).not.toBe(byHand);
    expect(await pinned(version())).toEqual(person(ALICE));
    expect(await pinned(byHand)).toEqual(UNKNOWN);
  });

  it('names whoever updated it, and keeps them through pause, resume and no change', async () => {
    const world = await start();
    await create(world, ALICE);
    await update(world, 'Another message', BOB);
    expect(await editorOf(world)).toEqual(person(BOB));
    await update(world, 'Another message', ALICE);
    await world.bureau.workflows!.pause('digest', {
      expectedHash: await hashOf(world),
      actor: ALICE,
    });
    await world.bureau.workflows!.resume('digest', {
      expectedHash: await hashOf(world),
      actor: ALICE,
    });
    expect(await editorOf(world)).toEqual(person(BOB));
  });

  it('gives the schedule a workflow file owns that workflow’s editor', async () => {
    const world = await start();
    await create(world, ALICE);
    const page = await world.bureau.schedules.list();
    const schedule = page!.items.find((item) => item.id.startsWith('bureau-workflow-schedule:'));
    expect(schedule).toBeDefined();
    const answer = await world.editorOf({ kind: 'schedule', id: schedule!.id });
    expect(answer).toEqual(person(ALICE));
  });

  it('reads unknown after the file is changed on disk', async () => {
    const world = await start();
    await create(world, ALICE);
    const text = world.workflowSource.text('digest')!;
    world.workflowSource.set('digest', text.replace('Write the digest', 'Do other things'));
    await world.bureau.workflows!.refresh();
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('names the second creator of identical content made again', async () => {
    const world = await start();
    await create(world, ALICE);
    await world.bureau.workflows!.delete('digest', { expectedHash: await hashOf(world) });
    expect(await editorOf(world)).toEqual(UNKNOWN);
    await create(world, BOB);
    expect(await editorOf(world)).toEqual(person(BOB));
  });

  it('leaves no editor when it stops between the file’s write and the editor’s', async () => {
    const world = await start();
    await create(world, ALICE);
    world.stopRecording();
    await update(world, 'Another message', BOB);
    expect(await editorOf(world)).toEqual(UNKNOWN);
  });

  it('keeps the winner of two saves at once', async () => {
    const world = await start();
    await create(world, ALICE);
    const expectedHash = await hashOf(world);
    await Promise.allSettled(
      [ALICE, BOB].map((actor) =>
        world.bureau.workflows!.update('digest', workflowDefinition('digest', `By ${actor}`), {
          expectedHash,
          actor,
        }),
      ),
    );
    const winner = world.workflowSource.text('digest')!.includes(`By ${ALICE}`) ? ALICE : BOB;
    expect(await editorOf(world)).toEqual(person(winner));
  });
});

/** A plugin that contributes one code workflow, `kit:sync`. */
const kit = {
  descriptor: definePlugin({
    name: 'kit',
    version: '1.0.0',
    description: 'Contributes a code workflow.',
    setup: () => ({
      workflows: [
        {
          ...workflow({ name: 'sync' }).execute(async function* () {
            yield* [];
            return 'done';
          }),
          title: 'Sync',
          inputSchema: z.unknown(),
        },
      ],
    }),
  }),
  source: 'package' as const,
  location: '@example/kit',
};

describe('workflows nobody saved', () => {
  it('reads a plugin’s code workflow and workflow file as the deployment’s', async () => {
    const owner = createMemoryDefinitionSource('workflow', {});
    const plugin = createMemoryDefinitionSource('workflow', {});
    plugin.set('triager', JSON.stringify(workflowDefinition('linear:triager')));
    const source = layeredWorkflowSource([owner.source, pluginLayer(plugin.source, 'linear')]);
    const world = await start({
      workflowSource: { ...owner, source },
      overrides: { plugins: [kit] },
    });
    expect(await world.editorOf({ kind: 'workflow', id: 'kit:sync' })).toEqual(DEPLOYMENT);
    const triager = await world.bureau.workflows!.get('linear:triager');
    expect(triager?.state).toBe('ready');
    expect(await world.editorOf({ kind: 'workflow', id: 'linear:triager' })).toEqual(DEPLOYMENT);
  });

  it('names whoever scheduled a code workflow', async () => {
    const world = await start({ overrides: { plugins: [kit] } });
    const schedule = await world.bureau.schedules.createWorkflow(
      { workflowType: 'kit:sync', spec: '1h', workflowInput: {} },
      { actor: { principal: ALICE } },
    );
    expect(await world.editorOf({ kind: 'schedule', id: schedule!.id })).toEqual(person(ALICE));
  });
});

describe('a definition made again', () => {
  it('names whoever made a hook and a schedule again', async () => {
    const world = await start();
    const { bureau } = world;
    const schedule = { agentName: 'writer', input: 'x', spec: '1h' };
    const first = await bureau.schedules.create(schedule, { actor: { principal: ALICE } });
    const hook = await bureau.hooks!.create({ ...hookInput, principal: ALICE });
    await bureau.schedules.cancel(first!.id);
    await bureau.hooks!.delete(hook.id);
    const again = await bureau.schedules.create(schedule, { actor: { principal: BOB } });
    const hookAgain = await bureau.hooks!.create({ ...hookInput, principal: BOB });
    expect(await world.editorOf({ kind: 'schedule', id: again!.id })).toEqual(person(BOB));
    expect(await world.editorOf({ kind: 'hook', id: hookAgain.id })).toEqual(person(BOB));
  });

  it('names whoever made a workflow’s earlier content again after deleting it', async () => {
    const world = await start();
    const workflows = world.bureau.workflows!;
    const hash = async () => (await workflows.get('digest'))!.hash!;
    const definition = workflowDefinition('digest');
    await workflows.create('digest', definition, { actor: ALICE });
    await workflows.update('digest', workflowDefinition('digest', 'Something else'), {
      expectedHash: await hash(),
      actor: ALICE,
    });
    await workflows.delete('digest', { expectedHash: await hash() });
    await workflows.create('digest', definition, { actor: BOB });
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(person(BOB));
  });
});
