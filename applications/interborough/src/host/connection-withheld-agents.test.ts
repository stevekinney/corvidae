/**
 * COR-3235: to a member who may not use the plan, an agent that runs on it is an agent on a model
 * the deployment does not have, before anyone signed in, while the holder is signed in and after
 * they disconnect. Every answer is compared whole. Nothing a person writes is changed to hide it.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

type Workspace = Awaited<ReturnType<typeof sharedWorkspace>>;

const agentFile = (model: string) => `---\nname: Same\nmodel: ${model}\n---\nAnswer.\n`;

const teamFile = (child: string) =>
  `---\nname: Team\nmodel: openai/gpt-4.1\nchildren: [${child}]\n---\nLead.\n`;

const FILES = {
  'agents/filed.md': agentFile('chatgpt/gpt-5'),
  'agents/control.md': agentFile('chatgpt/no-such-model'),
  'agents/team-filed.md': teamFile('filed'),
  'agents/team-control.md': teamFile('control'),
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

/** The ways of asking that look an agent up. */
const LOOKUPS = ['definition', 'models', 'schedule', 'memory', 'goal', 'team', 'run', 'chat'];

/** Every way `actor` asks for `agent`, or the `only` one, and what each answers. */
async function asked(workspace: Workspace, actor: string, agent: string, only?: string) {
  const answers: Record<string, string> = {};
  const rpcAs = (method: string, params: object) => rpc(workspace, actor, method, params);
  const answer = async (method: string, params: object) => {
    const answered = await rpcAs(method, params);
    return answered.error ?? answered.result;
  };
  const team = { name: 'New team', model: 'openai/gpt-4.1', instructions: 'Lead.' };
  const ways: Record<string, () => Promise<unknown>> = {
    definition: () => answer('bureau.agents.definitions.get', { id: agent }),
    models: () => answer('bureau.agents.models', { agentName: agent }),
    schedule: () =>
      answer('bureau.schedules.create', { agentName: agent, spec: '1d', input: 'Go.' }),
    memory: async () => {
      const kept: any = await answer('bureau.memory.remember', {
        agentId: agent,
        content: 'Note.',
      });
      // The stored memory's own identifier differs between any two.
      return kept.outcome ?? kept;
    },
    goal: async () =>
      answer('bureau.goals.create', {
        agentName: agent,
        prompt: 'work',
        identity: { name: `goal-${++made}`, version: '1' },
        validator: { name: 'ok', version: await validatorVersion(workspace) },
        bounds: { maximumAttempts: 1, maximumTotalSteps: 3 },
      }),
    // A saved parent of the agent, as a member reads it, lists it and saves it, and a new one.
    team: async () => {
      const read = await rpcAs('bureau.agents.definitions.get', { id: `team-${agent}` });
      const listed = await rpcAs('bureau.agents.definitions.list', {});
      return [
        read.error ?? read.result,
        listed.result?.agents.find((entry: any) => entry.id === `team-${agent}`),
        await answer('bureau.agents.definitions.create', {
          id: `made-${++made}`,
          definition: { ...team, children: [agent] },
        }).then((created: any) => created.code ?? created.problem ?? 'made'),
        await answer('bureau.agents.definitions.update', {
          id: `team-${agent}`,
          expectedHash: read.result?.hash,
          definition: { ...team, children: [agent] },
        }).then((saved: any) => saved.message ?? saved.problem ?? 'saved'),
      ];
    },
    validate: () => answer('bureau.workflows.validate', { definition: stepping(agent) }),
    workflow: async () => {
      const id = `by-${actor}-${++made}-${agent}`;
      const created = await rpcAs('bureau.workflows.create', { id, definition: stepping(agent) });
      const stored = await rpcAs('bureau.workflows.get', { id });
      if (stored.result === undefined) return comparable(created.error).replace(id, 'WORKFLOW');
      // What a person wrote is what is stored.
      expect(stored.result.text).toContain(`"${agent}"`);
      const updated = await rpcAs('bureau.workflows.update', {
        id,
        expectedHash: stored.result.hash,
        definition: { ...stepping(agent), title: 'Renamed' },
      });
      return updated.error ?? 'saved';
    },
    run: async () => {
      const started = await rpcAs('bureau.workflows.start', {
        id: `steps-${agent}`,
        input: null,
      });
      if (started.error !== undefined) return started.error;
      let run: any;
      await waitUntil(async () => {
        run = (await rpcAs('bureau.workflows.runs.get', { runId: started.result.runId })).result;
        return run !== undefined && run.status !== 'running';
      });
      return [run.status, run.failure];
    },
    chat: async () => {
      const chat = await workspace.call(actor, 'POST', `/bureau/ag-ui/agents/${agent}/run`, {
        threadId: `session-${crypto.randomUUID()}`,
        runId: crypto.randomUUID(),
        messages: [{ id: crypto.randomUUID(), role: 'user', content: 'plan' }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      });
      return [chat.status, chat.text];
    },
  };
  for (const [name, way] of Object.entries(ways))
    if (only === undefined || only === name) answers[name] = comparable(await way());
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
  await connectSharedKey(workspace);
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

/** The shared OpenAI key, saved by an administrator and answered here: nothing leaves the host. */
async function connectSharedKey(workspace: Workspace): Promise<void> {
  const realFetch = globalThis.fetch;
  cleanups.push(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://api.openai.com')) return realFetch(input, init);
    if (url.includes('/models'))
      return Response.json({ object: 'list', data: [{ id: 'gpt-4.1', object: 'model' }] });
    const body = input instanceof Request ? await input.text() : String(init?.body ?? '');
    const answer = {
      id: 'answer',
      created: 1,
      model: 'gpt-4.1',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    if ((JSON.parse(body) as { stream?: boolean }).stream !== true)
      return Response.json({
        ...answer,
        object: 'chat.completion',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'noted' }, finish_reason: 'stop' },
        ],
      });
    const chunk = {
      ...answer,
      object: 'chat.completion.chunk',
      choices: [
        { index: 0, delta: { role: 'assistant', content: 'noted' }, finish_reason: 'stop' },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof fetch;
  const providers = await workspace.call('admin', 'GET', '/host/providers');
  const connected = await workspace.call('admin', 'PUT', '/host/providers/openai', {
    apiKey: 'sk-test-shared-key',
    operationId: 'connect',
    expectedRevision: (JSON.parse(providers.text) as { configurationRevision: string | null })
      .configurationRevision,
  });
  expect(connected.status, connected.text).toBe(200);
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('an agent whose compaction summarizer is on the plan', () => {
  test('stays ready for a member without access, whose chat goes on uncompacted', async () => {
    const workspace = await sharedWorkspace();
    await connectSharedKey(workspace);
    await workspace.signIn('admin');
    const settings = await rpc(workspace, 'admin', 'bureau.settings.get', {});
    const set = await rpc(workspace, 'admin', 'bureau.settings.update', {
      expectedRevision: settings.result.revision,
      patch: { 'context.summarizerModel': 'chatgpt/gpt-5' },
    });
    expect(set.error).toBeUndefined();
    const made = await rpc(workspace, 'admin', 'bureau.agents.definitions.create', {
      id: 'long',
      definition: {
        name: 'Long',
        model: 'openai/gpt-4.1',
        instructions: 'Answer.',
        compaction: { enabled: true, thresholdPercent: 50 },
      },
    });
    expect(made.error).toBeUndefined();

    const errors = spyOn(console, 'error');
    cleanups.push(() => errors.mockRestore());
    const listed = await rpc(workspace, 'bob', 'bureau.agents.definitions.get', { id: 'long' });
    const threadId = `session-${crypto.randomUUID()}`;
    const answers: string[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const chat = await workspace.call('bob', 'POST', '/bureau/ag-ui/agents/long/run', {
        threadId,
        runId: crypto.randomUUID(),
        messages: [{ id: crypto.randomUUID(), role: 'user', content: 'word '.repeat(150_000) }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      });
      answers.push(chat.text);
    }

    expect(listed.result.state).toBe('ready');
    for (const answer of answers) {
      expect(answer).toContain('RUN_FINISHED');
      expect(answer).not.toMatch(/chatgpt|gpt-5/u);
    }
    // A summary was due and was refused, which the server says, and the plan was never asked.
    expect(JSON.stringify(errors.mock.calls)).toContain('could not compact its conversation');
    expect(workspace.sent).toEqual([]);
  });
});

describe('an agent on the plan, to a member who may not use it', () => {
  test('is an agent on an unknown model before a plan, with one and after a disconnect', async () => {
    const workspace = await opened();

    await same(workspace, 'before a plan');
    await workspace.signIn('admin');
    await same(workspace, 'with the plan');
    // The control: the holder's answers do tell the two apart, at every lookup.
    const held = await asked(workspace, 'admin', 'filed');
    const none = await asked(workspace, 'admin', 'control');
    for (const lookup of LOOKUPS) expect(held[lookup], lookup).not.toEqual(none[lookup]);
    const disconnected = await workspace.call('admin', 'DELETE', '/host/chatgpt');
    expect(disconnected.status).toBeLessThan(300);
    await same(workspace, 'after a disconnect');
    expect(workspace.sent).toEqual([]);
  });

  // The catalog reads the plan's rows on demand, so each lookup is asked before any other has.
  test.each(LOOKUPS)('is unknown to the first %s asked for after a sign-in', async (lookup) => {
    const workspace = await opened();
    await workspace.signIn('admin');

    const withheld = await asked(workspace, 'bob', 'filed', lookup);

    expect(withheld).toEqual(await asked(workspace, 'bob', 'control', lookup));
  });

  test('stays the holder’s working child after another administrator saves its parent', async () => {
    const workspace = await opened();
    await workspace.signIn('admin');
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
