/**
 * COR-3421 — every management operation that writes a definition names its caller as the editor.
 * Each row makes what it needs with no editor, then reads the editor of what the one request wrote.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'bun:test';

import { createMemoryAssetStorage } from '../../assets/storage.ts';
import type { DefinitionReference } from '../../definition-editor.ts';
import { agentFileDirectory } from '../../sources/agent-file-directory.ts';
import { layeredAgentSource } from '../../sources/layered-source.ts';
import { pluginLayer } from '../../sources/plugin-layer.ts';
import {
  agentDefinition,
  type EditorWorld,
  openEditorWorld,
  person,
  workflowDefinition,
} from '../../testing/definition-editor-bureau.test-support.ts';
import { createMemoryDefinitionSource } from '../../testing/memory-definition-source.test-support.ts';
import { createBureauHandler } from '../create-bureau-handler.ts';
import { authentication, rpc } from './management-fixtures.test-support.ts';

const CALLER = 'api-key:operator';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A request to make, and the definition it writes, named from the request’s answer. */
interface Request {
  readonly method: string;
  readonly params: unknown;
  readonly written: (answer: Record<string, unknown>) => DefinitionReference;
}

const hookInput = {
  action: { type: 'webhook' as const, url: 'https://receiver.example/hook' },
  events: ['run.settled'],
};

/** The operations take no `name`: the identifier is the request’s. */
function workflowBody(message?: string) {
  const { name: _name, ...body } = workflowDefinition('digest', message) as { name?: string };
  return body;
}

const researcher = () => ({ kind: 'agent' as const, id: 'researcher' });
const digest = () => ({ kind: 'workflow' as const, id: 'digest' });
const answered = (kind: 'schedule' | 'hook') => (answer: Record<string, unknown>) => ({
  kind,
  id: String(answer['id']),
});

async function researcherHash({ bureau }: EditorWorld) {
  await bureau.agents.create('researcher', agentDefinition());
  return async () => (await bureau.agents.detail('researcher'))!.definitionHash!;
}

const operations: Record<string, (world: EditorWorld) => Promise<Request>> = {
  'bureau.agents.definitions.create': async () => ({
    method: 'bureau.agents.definitions.create',
    params: { id: 'researcher', definition: agentDefinition() },
    written: researcher,
  }),
  'bureau.agents.definitions.update': async (world) => {
    const hash = await researcherHash(world);
    return {
      method: 'bureau.agents.definitions.update',
      params: {
        id: 'researcher',
        expectedHash: await hash(),
        definition: agentDefinition('Changed.\n'),
      },
      written: researcher,
    };
  },
  'bureau.agents.definitions.addreference': async (world) => {
    const hash = await researcherHash(world);
    return {
      method: 'bureau.agents.definitions.addreference',
      params: {
        id: 'researcher',
        expectedHash: await hash(),
        name: 'notes.md',
        content: 'Notes.',
      },
      written: researcher,
    };
  },
  'bureau.agents.definitions.duplicate': async () => ({
    method: 'bureau.agents.definitions.duplicate',
    params: { id: 'linear:triager' },
    written: (answer) => ({ kind: 'agent', id: String(answer['id']) }),
  }),
  'bureau.agents.definitions.rename': async (world) => {
    const hash = await researcherHash(world);
    return {
      method: 'bureau.agents.definitions.rename',
      params: { id: 'researcher', to: 'scholar', expectedHash: await hash() },
      written: () => ({ kind: 'agent', id: 'scholar' }),
    };
  },
  'bureau.agents.versions.restore': async (world) => {
    const hash = await researcherHash(world);
    await world.bureau.agents.update('researcher', agentDefinition('Second.\n'), {
      expectedHash: await hash(),
    });
    return {
      method: 'bureau.agents.versions.restore',
      params: { id: 'researcher', revision: 1, expectedHash: await hash() },
      written: researcher,
    };
  },
  'bureau.agents.overrides.update': async ({ bureau }) => ({
    method: 'bureau.agents.overrides.update',
    params: {
      id: 'writer',
      expectedHash: (await bureau.agents.overrides.get('writer'))!.hash,
      overrides: { instructions: 'Be bold.' },
    },
    written: () => ({ kind: 'agent', id: 'writer' }),
  }),
  'bureau.workflows.create': async () => ({
    method: 'bureau.workflows.create',
    params: { id: 'digest', definition: workflowBody() },
    written: digest,
  }),
  'bureau.workflows.update': async ({ bureau }) => {
    await bureau.workflows!.create('digest', workflowDefinition('digest'));
    return {
      method: 'bureau.workflows.update',
      params: {
        id: 'digest',
        expectedHash: (await bureau.workflows!.get('digest'))!.hash,
        definition: workflowBody('Changed'),
      },
      written: digest,
    };
  },
  'bureau.schedules.create': async () => ({
    method: 'bureau.schedules.create',
    params: { agentName: 'writer', input: 'x', spec: '1h' },
    written: answered('schedule'),
  }),
  'bureau.schedules.update': async ({ bureau }) => {
    const { id } = (await bureau.schedules.create({
      agentName: 'writer',
      input: 'x',
      spec: '1h',
    }))!;
    return {
      method: 'bureau.schedules.update',
      params: { scheduleId: id, spec: '2h' },
      written: () => ({ kind: 'schedule', id }),
    };
  },
  'bureau.hooks.create': async () => ({
    method: 'bureau.hooks.create',
    params: hookInput,
    written: answered('hook'),
  }),
  'bureau.hooks.update': async ({ bureau }) => {
    const { id } = await bureau.hooks!.create({ ...hookInput, principal: CALLER });
    // Whoever made it is replaced by nobody, so only the request can name the caller again.
    await bureau.hooks!.update(id, { events: ['run.settled', 'run.error'] });
    return {
      method: 'bureau.hooks.update',
      params: { hookId: id, events: ['run.error'] },
      written: () => ({ kind: 'hook', id }),
    };
  },
  'bureau.hooks.duplicate': async ({ bureau }) => {
    const { id } = await bureau.hooks!.create({ ...hookInput, principal: CALLER });
    return {
      method: 'bureau.hooks.duplicate',
      params: { hookId: id },
      written: answered('hook'),
    };
  },
};

/** A source with a plugin layer to copy from, or one on disk, which holds reference documents. */
async function agentSourceFor(name: string) {
  const owner = createMemoryDefinitionSource('agent', { tools: {} });
  if (name.endsWith('duplicate')) {
    const plugin = createMemoryDefinitionSource('agent', { tools: {} });
    plugin.set('triager', `---\nmodel: ${agentDefinition().model}\n---\nSort them.\n`);
    return {
      ...owner,
      source: layeredAgentSource([owner.source, pluginLayer(plugin.source, 'linear')]),
    };
  }
  if (name.endsWith('addreference')) {
    const directory = await mkdtemp(join(tmpdir(), 'bureau-editor-operations-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    return { ...owner, source: agentFileDirectory(directory, { tools: {} }) };
  }
  return owner;
}

describe('the editor of what a management operation writes', () => {
  it.each(Object.keys(operations))('is the caller of %s', async (name) => {
    const world = await openEditorWorld({
      agentSource: await agentSourceFor(name),
      overrides: {
        id: 'editor-operations',
        savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true },
        // The handler serves the asset routes, so it needs a Bureau with an asset service.
        assets: { storage: createMemoryAssetStorage() },
      },
    });
    cleanups.push(() => world.dispose());
    const request = await operations[name]!(world);
    const handler = createBureauHandler(world.bureau, { authentication });
    const response = await rpc(handler, request.method, request.params, 'operator-key');
    expect(response.error).toBeUndefined();
    expect(await world.editorOf(request.written(response.result!))).toEqual(person(CALLER));
  });
});
