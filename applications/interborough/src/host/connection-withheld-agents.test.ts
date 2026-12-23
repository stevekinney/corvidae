/**
 * COR-3235: to a member who may not use the plan, an agent that runs on it is an agent on a model
 * the deployment does not have, before anyone signed in, while the holder is signed in and after
 * they disconnect. Every answer is compared whole. Nothing a person writes is changed to hide it.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

const agentFile = (model: string) => `---\nname: Same\nmodel: ${model}\n---\nAnswer.\n`;

const FILES = {
  'agents/filed.md': agentFile('chatgpt/gpt-5'),
  'agents/control.md': agentFile('chatgpt/no-such-model'),
  'validators/ok.json': JSON.stringify({ kind: 'match', description: 'ok', phrases: ['planned'] }),
};

const stepping = (agent: string) => ({
  title: 'Title',
  description: 'Description',
  trigger: { kind: 'manual' },
  steps: [
    { title: 'Step', kind: 'activity', handler: 'agent', input: { agent, message: 'hello' } },
  ],
});

async function rpc(workspace: Workspace, actor: string, method: string, params: object) {
  const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  return JSON.parse(reply.text) as { result?: any; error?: unknown };
}

/** An answer with what differs between any two agents, runs and moments taken out. */
function comparable(answer: unknown): string {
  return JSON.stringify(answer)
    .replaceAll(/chatgpt\/(?:gpt-5|no-such-model)/gu, 'MODEL')
    .replaceAll(/\b(?:gpt-5|no-such-model)\b/gu, 'MODEL')
    .replaceAll(/\b(?:filed|control)\b/gu, 'AGENT')
    .replaceAll(/[0-9a-f]{64}/gu, 'HASH')
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, 'TIME')
    .replaceAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu, 'ID')
    .replaceAll(
      /(?:timestamp|startedAt|createdAt|updatedAt|durationMilliseconds)\\*":\d+/gu,
      'TIME',
    );
}

let made = 0;

/** Every way `actor` asks for `agent`, and what each answers. */
async function asked(workspace: Workspace, actor: string, agent: string) {
  const answers: Record<string, string> = {};
  const ask = async (name: string, method: string, params: object) => {
    const answered = await rpc(workspace, actor, method, params);
    answers[name] = comparable(answered.error ?? answered.result);
    return answered;
  };
  await ask('definition', 'bureau.agents.definitions.get', { id: agent });
  await ask('models', 'bureau.agents.models', { agentName: agent });
  await ask('schedule', 'bureau.schedules.create', { agentName: agent, spec: '1d', input: 'Go.' });
  await ask('goal', 'bureau.goals.create', {
    agentName: agent,
    prompt: 'work',
    identity: { name: `goal-${++made}`, version: '1' },
    validator: { name: 'ok', version: await validatorVersion(workspace) },
    bounds: { maximumAttempts: 1, maximumTotalSteps: 3 },
  });
  await ask('validate', 'bureau.workflows.validate', { definition: stepping(agent) });
  const id = `by-${actor}-${++made}-${agent}`;
  const created = await rpc(workspace, actor, 'bureau.workflows.create', {
    id,
    definition: stepping(agent),
  });
  answers['create'] = comparable(created.error ?? 'made').replace(id, 'WORKFLOW');
  const stored = await rpc(workspace, actor, 'bureau.workflows.get', { id });
  if (stored.result !== undefined) {
    // What a person wrote is what is stored.
    expect(stored.result.text).toContain(`"${agent}"`);
    const updated = await rpc(workspace, actor, 'bureau.workflows.update', {
      id,
      expectedHash: stored.result.hash,
      definition: { ...stepping(agent), title: 'Renamed' },
    });
    answers['update'] = comparable(updated.error ?? 'saved');
  }
  const started = await rpc(workspace, actor, 'bureau.workflows.start', {
    id: `steps-${agent}`,
    input: null,
  });
  if (started.error !== undefined) answers['run'] = comparable(started.error);
  else {
    let run: any;
    await waitUntil(async () => {
      run = (
        await rpc(workspace, actor, 'bureau.workflows.runs.get', { runId: started.result.runId })
      ).result;
      return run !== undefined && run.status !== 'running';
    });
    answers['run'] = comparable([run.status, run.failure]);
  }
  const chat = await workspace.call(actor, 'POST', `/bureau/ag-ui/agents/${agent}/run`, {
    threadId: `session-${crypto.randomUUID()}`,
    runId: crypto.randomUUID(),
    messages: [{ id: crypto.randomUUID(), role: 'user', content: 'plan' }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });
  answers['chat'] = comparable([chat.status, chat.text]);
  return answers;
}

async function validatorVersion(workspace: Workspace): Promise<string> {
  let version: string | undefined;
  await waitUntil(async () => {
    const listed = await rpc(workspace, 'admin', 'bureau.validators.list', {});
    version = listed.result?.validators[0]?.version;
    return version !== undefined;
  });
  return version!;
}

async function opened() {
  const workspace = await sharedWorkspace(FILES);
  for (const agent of ['filed', 'control']) {
    const written = await rpc(workspace, 'admin', 'bureau.workflows.create', {
      id: `steps-${agent}`,
      definition: stepping(agent),
    });
    expect(written.error).toBeUndefined();
  }
  return workspace;
}

/** Both kinds of member without access ask for the plan's agent and the one on no model. */
async function same(workspace: Workspace, phase: string) {
  for (const actor of ['other-admin', 'bob']) {
    const withheld = await asked(workspace, actor, 'filed');
    const unknown = await asked(workspace, actor, 'control');
    expect(withheld, `${phase}, ${actor}`).toEqual(unknown);
  }
}

describe('an agent on the plan, to a member who may not use it', () => {
  test('is an agent on an unknown model before a plan, with one and after a disconnect', async () => {
    const workspace = await opened();

    await same(workspace, 'before a plan');
    await workspace.signIn('admin');
    await same(workspace, 'with the plan');
    const disconnected = await workspace.call('admin', 'DELETE', '/host/chatgpt');
    expect(disconnected.status).toBeLessThan(300);
    await same(workspace, 'after a disconnect');
    expect(workspace.sent).toEqual([]);
  });

  test('stays the holder’s working child after another administrator saves its parent', async () => {
    const workspace = await opened();
    await workspace.signIn('admin');
    const providers = await workspace.call('admin', 'GET', '/host/providers');
    const connected = await workspace.call('admin', 'PUT', '/host/providers/openai', {
      apiKey: 'sk-test-shared-parent',
      operationId: 'connect',
      expectedRevision: (JSON.parse(providers.text) as { configurationRevision: string | null })
        .configurationRevision,
    });
    expect(connected.status, connected.text).toBe(200);
    const parent = (instructions: string) => ({
      name: 'Team',
      model: 'openai/gpt-4.1',
      instructions,
      children: ['filed'],
    });
    const created = await rpc(workspace, 'admin', 'bureau.agents.definitions.create', {
      id: 'team',
      definition: parent('Lead.'),
    });
    expect(created.error).toBeUndefined();
    const read = await rpc(workspace, 'other-admin', 'bureau.agents.definitions.get', {
      id: 'team',
    });

    const saved = await rpc(workspace, 'other-admin', 'bureau.agents.definitions.update', {
      id: 'team',
      expectedHash: read.result.hash,
      definition: parent('Lead well.'),
    });

    expect(saved.error).toBeUndefined();
    const held = await rpc(workspace, 'admin', 'bureau.agents.definitions.get', { id: 'team' });
    expect(held.result.state).toBe('ready');
    expect(held.result.definition.children).toEqual(['filed']);
  });
});
