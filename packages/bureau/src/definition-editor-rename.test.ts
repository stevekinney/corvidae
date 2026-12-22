/**
 * COR-3421 — a saved agent's identifier change: the renamer edits the agent, at whatever stage the
 * change stops and resumes, and what only refers to the agent keeps its editor.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, it } from 'bun:test';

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
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

/** A Bureau that may rename, over an agent source whose next delete or write can be refused. */
async function start() {
  const agentSource = createMemoryDefinitionSource('agent', { tools: {} });
  let failing: 'write' | 'delete' | undefined;
  const refuse = (operation: 'write' | 'delete') => {
    if (failing !== operation) return;
    failing = undefined;
    throw new Error(`the ${operation} failed`);
  };
  const source: typeof agentSource.source = {
    ...agentSource.source,
    write: async (...parameters) => {
      refuse('write');
      return agentSource.source.write(...parameters);
    },
    delete: async (...parameters) => {
      refuse('delete');
      return agentSource.source.delete(...parameters);
    },
  };
  const world = await openEditorWorld({
    agentSource: { ...agentSource, source },
    overrides: { savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true } },
  });
  worlds.push(world);
  await world.bureau.agents.create('researcher', agentDefinition(), { savedBy: ALICE });
  const expectedHash = (await world.bureau.agents.detail('researcher'))!.definitionHash!;
  return {
    world,
    failNext: (operation: 'write' | 'delete') => (failing = operation),
    rename: (actor?: string) =>
      world.bureau.agents.rename('researcher', 'scholar', {
        expectedHash,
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
      const journal = await world.storage.get('bureau-agent-id-rename:v1:researcher');
      expect(JSON.parse(new TextDecoder().decode(journal!))).toMatchObject({ renamer: BOB });
      await rename();
      expect(await editorOf()).toEqual(person(BOB));
    },
  );

  it('keeps the first renamer when somebody else asks for the same change again', async () => {
    const { failNext, rename, editorOf } = await start();
    failNext('delete');
    expect(await rejectionOf(rename(BOB))).toBeInstanceOf(Error);
    await rename(ALICE);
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
});
