/**
 * COR-3421 — a saved agent's identifier change: the renamer edits the agent, at whatever stage the
 * change stops and resumes, and what only refers to the agent keeps its editor.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { definitionDigest } from './definition-editor.ts';
import { agentFileDirectory } from './sources/agent-file-directory.ts';
import {
  agentDefinition,
  ALICE,
  BOB,
  type EditorWorld,
  openEditorWorld,
  person,
  UNKNOWN,
  workflowDefinition,
} from './testing/definition-editor-bureau.test-support.ts';
import { createMemoryDefinitionSource } from './testing/memory-definition-source.test-support.ts';

const worlds: EditorWorld[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

/** A Bureau that may rename, over an agent source whose next delete or write can be refused. */
async function start(agents?: ReturnType<typeof createMemoryDefinitionSource<'agent'>>['source']) {
  const agentSource = createMemoryDefinitionSource('agent', { tools: {} });
  const base = agents ?? agentSource.source;
  let failing: 'write' | 'delete' | undefined;
  const refuse = (operation: 'write' | 'delete') => {
    if (failing !== operation) return;
    failing = undefined;
    throw new Error(`the ${operation} failed`);
  };
  const workflows = createMemoryDefinitionSource('workflow', {});
  let failingDependents = false;
  const workflowSource: typeof workflows.source = {
    ...workflows.source,
    write: async (...parameters) => {
      if (failingDependents) {
        failingDependents = false;
        throw new Error('the dependent write failed');
      }
      return workflows.source.write(...parameters);
    },
  };
  const source: typeof agentSource.source = {
    ...base,
    write: async (...parameters) => {
      refuse('write');
      return base.write(...parameters);
    },
    delete: async (...parameters) => {
      refuse('delete');
      return base.delete(...parameters);
    },
  };
  const world = await openEditorWorld({
    agentSource: { ...agentSource, source },
    workflowSource: { ...workflows, source: workflowSource },
    overrides: { savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true } },
  });
  worlds.push(world);
  await world.bureau.agents.create('researcher', agentDefinition(), { savedBy: ALICE });
  const expectedHash = (await world.bureau.agents.detail('researcher'))!.definitionHash!;
  return {
    world,
    expectedHash,
    failNext: (operation: 'write' | 'delete') => (failing = operation),
    failNextDependent: () => (failingDependents = true),
    rename: (actor?: string, definition?: ReturnType<typeof agentDefinition>) =>
      world.bureau.agents.rename('researcher', 'scholar', {
        expectedHash,
        ...(definition === undefined ? {} : { definition }),
        ...(actor === undefined ? {} : { actor }),
      }),
    editorOf: () => world.editorOf({ kind: 'agent', id: 'scholar' }),
  };
}

describe('renaming a saved agent', () => {
  it('makes the renamer its editor', async () => {
    const { rename, editorOf } = await start();
    await rename(BOB);
    expect(await editorOf()).toEqual(person(BOB));
  });

  it('reads unknown when nobody in particular renamed it', async () => {
    const { rename, editorOf } = await start();
    await rename('anonymous:local');
    expect(await editorOf()).toEqual(UNKNOWN);
  });

  it.each(['write', 'delete'] as const)(
    'names the first renamer when a change stopped at the %s is resumed by no one',
    async (operation) => {
      const { world, failNext, rename, editorOf } = await start();
      failNext(operation);
      expect(await rejectionOf(rename(BOB))).toBeInstanceOf(Error);
      // An older release advances a journal by comparing its text, so it keeps these fields only.
      const journal = await world.storage.get('bureau-agent-id-rename:v1:researcher');
      expect(Object.keys(JSON.parse(new TextDecoder().decode(journal!)) as object)).toEqual([
        'from',
        'to',
        'sourceHash',
        'phase',
      ]);
      await rename();
      expect(await editorOf()).toEqual(person(BOB));
    },
  );

  it('names the renamer of a change that stopped while rewriting what refers to it', async () => {
    const { world, failNextDependent, rename, editorOf } = await start();
    const definition = workflowDefinition('digest', 'Write it', 'researcher');
    await world.bureau.workflows!.create('digest', definition, { actor: ALICE });
    failNextDependent();
    expect(await rejectionOf(rename(BOB))).toBeInstanceOf(Error);
    await rename();
    expect(await editorOf()).toEqual(person(BOB));
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(person(ALICE));
  });

  it('makes the renamer the editor of an agent renamed with edits', async () => {
    const { rename, editorOf } = await start();
    await rename(BOB, { ...agentDefinition(), instructions: 'Read carefully.' });
    expect(await editorOf()).toEqual(person(BOB));
  });

  it('names nobody when the stored renamer cannot be read', async () => {
    const { world, failNext, rename, editorOf } = await start();
    failNext('write');
    expect(await rejectionOf(rename(BOB))).toBeInstanceOf(Error);
    const key = 'bureau-definition-editor:v1:rename:researcher';
    await world.storage.put(key, new TextEncoder().encode('{"version":2}'));
    await rename();
    expect(await editorOf()).toEqual(UNKNOWN);
  });

  it.each([
    ['nobody in particular starts the change', 'anonymous:local', UNKNOWN],
    ['somebody else starts the change', ALICE, person(ALICE)],
  ])('drops a renamer left behind when %s', async (_name, actor, editor) => {
    const { world, rename, editorOf, expectedHash } = await start();
    // What a release that ends a journal without knowing of the record leaves behind.
    const intent = { from: 'researcher', to: 'scholar', sourceHash: expectedHash, target: null };
    const left = JSON.stringify({
      version: 1,
      digest: definitionDigest(intent),
      editor: { by: 'person', principal: BOB },
    });
    const key = 'bureau-definition-editor:v1:rename:researcher';
    await world.storage.put(key, new TextEncoder().encode(left));
    await rename(actor);
    expect(await editorOf()).toEqual(editor);
    expect(await world.storage.get(key)).toBeNull();
  });

  it('removes the renamer when a change is refused before it publishes', async () => {
    const { world, rename, expectedHash } = await start();
    const key = 'bureau-definition-editor:v1:rename:researcher';
    await world.bureau.agents.create('scholar', agentDefinition('Taken.\n'));
    expect(await rejectionOf(rename(BOB))).toBeInstanceOf(Error);
    expect(await world.storage.get(key)).toBeNull();
    expect((await world.bureau.agents.detail('researcher'))!.definitionHash).toBe(expectedHash);
  });

  it('keeps the first renamer when somebody else asks for the same change again', async () => {
    const { failNext, rename, editorOf } = await start();
    failNext('delete');
    expect(await rejectionOf(rename(BOB))).toBeInstanceOf(Error);
    await rename(ALICE);
    expect(await editorOf()).toEqual(person(BOB));
  });

  /**
   * Holds the next read of the renamer, before or after storage answers it: `reached` settles when
   * a caller is there, and `release` lets it go on.
   */
  function holdRenamerRead(world: EditorWorld, when: 'before' | 'after') {
    const { storage } = world;
    const get = storage.get.bind(storage);
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    let held = false;
    storage.get = async (key) => {
      if (held || key !== 'bureau-definition-editor:v1:rename:researcher') return get(key);
      held = true;
      const early = when === 'after' ? await get(key) : undefined;
      reached.resolve();
      await released.promise;
      return when === 'after' ? early! : get(key);
    };
    return { reached: reached.promise, release: () => released.resolve() };
  }

  /** A change stopped with only the old file left to remove, so two retries both reach it. */
  async function stoppedAtCutover() {
    const started = await start();
    started.failNext('delete');
    expect(await rejectionOf(started.rename(BOB))).toBeInstanceOf(Error);
    return started;
  }

  it('keeps the renamer when the other of two identical changes completes first', async () => {
    const { world, rename, editorOf } = await stoppedAtCutover();
    const { reached, release } = holdRenamerRead(world, 'before');
    const late = rename(BOB);
    await reached;
    await rename(BOB);
    release();
    await late;
    expect(await editorOf()).toEqual(person(BOB));
  });

  it.each([
    ['other content', [agentDefinition('By alice.\n')]],
    ['other content and back', [agentDefinition('By alice.\n'), agentDefinition()]],
  ])('keeps a person who saved %s from a late renamer', async (_name, saves) => {
    const { world, rename, editorOf } = await stoppedAtCutover();
    const { reached, release } = holdRenamerRead(world, 'after');
    const late = rename(BOB);
    await reached;
    await rename(BOB);
    const { agents } = world.bureau;
    for (const definition of saves) {
      const expectedHash = (await agents.detail('scholar'))!.definitionHash!;
      await agents.update('scholar', definition, { expectedHash, savedBy: ALICE });
    }
    release();
    await late;
    expect(await editorOf()).toEqual(person(ALICE));
  });

  it.each([
    ['', undefined],
    [' with edits', 'Read carefully.'],
  ])('names the renamer of an agent with a reference document, renamed%s', async (_name, edit) => {
    // Only the directory source writes a reference document.
    const directory = await mkdtemp(join(tmpdir(), 'bureau-editor-'));
    directories.push(directory);
    const { world, editorOf } = await start(agentFileDirectory(directory, { tools: {} }));
    const { agents } = world.bureau;
    const hash = async () => (await agents.detail('researcher'))!.definitionHash!;
    await agents.addReference('researcher', 'notes', 'Read this.\n', {
      expectedHash: await hash(),
      savedBy: ALICE,
    });
    const detail = (await agents.detail('researcher'))!;
    await agents.rename('researcher', 'scholar', {
      expectedHash: detail.definitionHash!,
      actor: BOB,
      ...(edit === undefined ? {} : { definition: { ...detail.definition!, instructions: edit } }),
      expectedReferences: detail.referenceDocuments,
    });
    expect(await editorOf()).toEqual(person(BOB));
  });

  it('leaves no editor when the change stops before the editor is written', async () => {
    const { world, rename, editorOf } = await start();
    world.stopRecording();
    await rename(BOB);
    expect(await editorOf()).toEqual(UNKNOWN);
  });

  it('keeps the editor of everything it rewrote only for the new name', async () => {
    const { world, rename } = await start();
    const { bureau } = world;
    const definition = workflowDefinition('digest', 'Write it', 'researcher');
    await bureau.workflows!.create('digest', definition, { actor: ALICE });
    const hook = await bureau.hooks!.create({
      action: { type: 'webhook', url: 'https://receiver.example/hook' },
      events: ['run.settled'],
      scope: { kind: 'agent', id: 'researcher' },
      principal: ALICE,
    });
    const schedule = await bureau.schedules.create(
      { agentName: 'researcher', input: 'x', spec: '1h' },
      { actor: { principal: ALICE } },
    );
    await rename(BOB);
    expect((await bureau.hooks!.get(hook.id))!.scope).toEqual({ kind: 'agent', id: 'scholar' });
    expect((await bureau.workflows!.get('digest'))!.text).toContain('scholar');
    for (const reference of [
      { kind: 'workflow', id: 'digest' },
      { kind: 'hook', id: hook.id },
      { kind: 'schedule', id: schedule!.id },
    ] as const) {
      expect([reference.kind, await world.editorOf(reference)]).toEqual([
        reference.kind,
        person(ALICE),
      ]);
    }
  });

  it('leaves the runs of a workflow file it rewrote to the key who wrote the file', async () => {
    const { world, rename } = await start();
    const { bureau } = world;
    const definition = workflowDefinition('digest', 'Write it', 'researcher');
    await bureau.workflows!.create('digest', definition, { startedBy: 'api-key' });
    await rename();
    await bureau.maintain(Date.now() + 60 * 60_000);

    let runs: readonly { readonly id: string }[] = [];
    await waitUntil(async () => {
      const page = await bureau.workflows!.listRuns({ workflow: 'digest', limit: 5, offset: 0 });
      runs = page.runs;
      return runs.length > 0;
    });
    expect((await bureau.workflows!.get('digest'))!.text).toContain('scholar');
    expect(await bureau.internals.runStarter(runs[0]!.id)).toBe('api-key');
  });
});
