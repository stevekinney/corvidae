/**
 * The agent definition client: each operation sends the method and params the Bureau expects and
 * parses what it answers, and {@link agentFaultOf} sorts a thrown fault by the wire fault code.
 * `Conflict` and `StaleRevision` share HTTP status 409, so the code, not the status, tells them
 * apart, and the literal envelopes below are what the Bureau handler puts on the wire.
 */
import { HttpClientError } from '@lostgradient/weft';
import { afterEach, describe, expect, test } from 'bun:test';

import {
  agentFaultOf,
  createAgent,
  deleteAgent,
  getAgentCatalog,
  getAgentDefinition,
  getAgentRenameImpact,
  hasAvailableModel,
  listAgentDefinitions,
  listAgentRevisions,
  renameAgent,
  updateAgent,
  type AgentDefinitionInput,
} from './agent-definitions.ts';
import {
  catalogFixture,
  faults,
  installBureauStub,
  readyAgent,
  revisionFixture,
  unkeyedModelFixtures,
  type BureauStub,
} from './bureau-stub.test-support.ts';

let stub: BureauStub | undefined;
afterEach(() => {
  stub?.restore();
  stub = undefined;
});

const definition: AgentDefinitionInput = {
  name: 'Researcher',
  description: null,
  model: 'anthropic/sonnet',
  tools: ['lookup-order'],
  card: [],
  instructions: 'Be careful.',
};

describe('renaming a saved agent with staged edits', () => {
  test('reads the authorized identifier-change impact from the Bureau', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.renameimpact': () => ({
        rewrites: {
          schedules: [{ id: 'daily', name: 'Daily research' }],
          workflows: [{ id: 'digest', title: 'Research digest' }],
          hooks: [{ id: 'settled', name: 'Research settled' }],
        },
        blocked: [],
      }),
    });

    await expect(getAgentRenameImpact('researcher', 'investigator')).resolves.toMatchObject({
      rewrites: { schedules: [{ id: 'daily' }] },
      blocked: [],
    });
    expect(stub.calls[0]).toMatchObject({
      method: 'bureau.agents.definitions.renameimpact',
      params: { id: 'researcher', to: 'investigator' },
    });
  });

  test('freezes the definition and references into the rename request', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.rename': () => ({
        from: 'researcher',
        to: 'investigator',
        sourceHash: 'hash-1',
        phase: 'cutover',
      }),
    });

    await renameAgent(
      'researcher',
      'investigator',
      'hash-1',
      undefined,
      { ...definition, name: 'Investigator' },
      [{ path: 'references/investigator/digest/brief.md', text: 'Brief.' }],
    );

    expect(stub.calls).toEqual([
      {
        method: 'bureau.agents.definitions.rename',
        params: {
          id: 'researcher',
          to: 'investigator',
          expectedHash: 'hash-1',
          definition: { ...definition, name: 'Investigator' },
          referenceDocuments: [{ path: 'references/investigator/digest/brief.md', text: 'Brief.' }],
        },
      },
    ]);
  });
});

describe('the models list', () => {
  test('get reads the models a file lists, and null for a file that lists none', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...readyAgent(),
        definition: { ...readyAgent().definition, models: ['anthropic/sonnet', 'openai/gpt-4.1'] },
      }),
    });

    const detail = await getAgentDefinition('researcher');

    expect(detail.definition?.models).toEqual(['anthropic/sonnet', 'openai/gpt-4.1']);
    stub.restore();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const plain = await getAgentDefinition('researcher');
    expect(plain.definition?.models).toBeNull();
  });

  test('update sends the models it is given, and sends none when the definition has none', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.update': () => ({ id: 'researcher', hash: 'hash-2' }),
    });

    await updateAgent('researcher', 'hash-1', {
      ...definition,
      models: ['anthropic/sonnet', 'openai/gpt-4.1'],
    });
    await updateAgent('researcher', 'hash-1', definition);

    expect(stub.calls[0]?.params).toMatchObject({
      definition: { models: ['anthropic/sonnet', 'openai/gpt-4.1'] },
    });
    expect(stub.calls[1]?.params).not.toHaveProperty('definition.models');
  });
});

describe('the interceptors list', () => {
  test('get reads the interceptors a file lists, and null for a file that lists none', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...readyAgent(),
        definition: { ...readyAgent().definition, interceptors: ['acme:audit'] },
      }),
    });

    const detail = await getAgentDefinition('researcher');

    expect(detail.definition?.interceptors).toEqual(['acme:audit']);
    stub.restore();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const plain = await getAgentDefinition('researcher');
    expect(plain.definition?.interceptors).toBeNull();
  });

  test('update sends the interceptors under that key', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.update': () => ({ id: 'researcher', hash: 'hash-2' }),
    });

    await updateAgent('researcher', 'hash-1', { ...definition, interceptors: ['acme:audit'] });

    expect(stub.calls[0]?.params).toMatchObject({
      definition: { interceptors: ['acme:audit'] },
    });
  });
});

describe('the reference document sizes (COR-2020)', () => {
  test('get reads the size of each document, and null for an agent with none', async () => {
    const sizes = [
      { path: 'refund-policy.md', size: 4096 },
      { path: 'shipping-zones.txt', size: 215_040 },
    ];
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => readyAgent({ referenceSizes: sizes }),
    });
    const detail = await getAgentDefinition('researcher');
    expect(detail.referenceSizes).toEqual(sizes);
    stub.restore();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const plain = await getAgentDefinition('researcher');
    expect(plain.referenceSizes).toBeNull();
  });

  test('get reads an agent from a Bureau that predates the field as having no sizes', async () => {
    const { referenceSizes: _omitted, ...older } = readyAgent();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => older });
    const read = await getAgentDefinition('researcher');
    expect(read.referenceSizes).toBeNull();
  });
});

describe('what a copy loses and where a copy came from (COR-2232, COR-2234)', () => {
  test('get keeps the dropped list, a name it has no words for included, and reads none as empty', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...readyAgent(),
        dropped: ['stopWhen', 'somethingNew'],
      }),
    });
    const stated = await getAgentDefinition('demo:helper');
    expect(stated.dropped).toEqual(['stopWhen', 'somethingNew']);
    stub.restore();
    const { dropped: _dropped, ...older } = readyAgent();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => older });
    const unstated = await getAgentDefinition('researcher');
    expect(unstated.dropped).toEqual([]);
  });

  test('get keeps from and the source’s version now, and reads a file that is not a copy as having neither', async () => {
    const from = { agent: 'demo:helper', version: '1.0.0' };
    const base = readyAgent();
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...base,
        definition: { ...base.definition, from },
        fromNow: '1.1.0',
      }),
    });
    const copy = await getAgentDefinition('helper');
    expect(copy.definition?.from).toEqual(from);
    expect(copy.fromNow).toBe('1.1.0');
    stub.restore();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const plain = await getAgentDefinition('researcher');
    expect(plain.definition?.from).toBeNull();
    expect(plain.fromNow).toBeNull();
  });
});

describe('the default effort', () => {
  test('get reads the effort a file sets, and null for a file that sets none', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...readyAgent(),
        definition: { ...readyAgent().definition, effort: 'xhigh' },
      }),
    });
    const set = await getAgentDefinition('researcher');
    expect(set.definition?.effort).toBe('xhigh');
    stub.restore();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const unset = await getAgentDefinition('researcher');
    expect(unset.definition?.effort).toBeNull();
  });

  test('get reads a definition from a Bureau that predates the field as having none', async () => {
    const { effort: _omitted, ...older } = readyAgent().definition ?? {};
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({ ...readyAgent(), definition: older }),
    });
    const read = await getAgentDefinition('researcher');
    expect(read.definition?.effort).toBeNull();
  });

  test('get refuses an effort this client does not know', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...readyAgent(),
        definition: { ...readyAgent().definition, effort: 'extreme' },
      }),
    });
    const failure = await getAgentDefinition('researcher').then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
  });

  test('update sends the effort it is given, null to remove it, and nothing when the definition has none', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.update': () => ({ id: 'researcher', hash: 'hash-2' }),
    });

    await updateAgent('researcher', 'hash-1', { ...definition, effort: 'high' });
    await updateAgent('researcher', 'hash-1', { ...definition, effort: null });
    await updateAgent('researcher', 'hash-1', definition);

    expect(stub.calls[0]?.params).toMatchObject({ definition: { effort: 'high' } });
    expect(stub.calls[1]?.params).toMatchObject({ definition: { effort: null } });
    expect(stub.calls[2]?.params).not.toHaveProperty('definition.effort');
  });
});

describe('the limits', () => {
  test('get reads the steps, cost and tools limits a file sets, and null for each it does not', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...readyAgent(),
        definition: {
          ...readyAgent().definition,
          limits: { steps: 12, cost: { run: 2, chat: 5, warn: [0.5] }, tools: null },
        },
      }),
    });
    const set = await getAgentDefinition('researcher');
    expect(set.definition?.limits).toEqual({
      steps: 12,
      cost: { run: 2, chat: 5, warn: [0.5] },
      tools: null,
    });
    stub.restore();
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const unset = await getAgentDefinition('researcher');
    expect(unset.definition?.limits).toEqual({ steps: null, cost: null, tools: null });
  });

  test('get reads a definition without limits as having none', async () => {
    const { limits: _omitted, ...older } = readyAgent().definition ?? {};
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({ ...readyAgent(), definition: older }),
    });
    const read = await getAgentDefinition('researcher');
    expect(read.definition?.limits).toEqual({ steps: null, cost: null, tools: null });
  });

  test('update sends the limits it is given under that key, and nothing when the definition has none', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.update': () => ({ id: 'researcher', hash: 'hash-2' }),
    });

    await updateAgent('researcher', 'hash-1', {
      ...definition,
      limits: { cost: { run: 1 }, tools: { calls: 3, seconds: 60 } },
    });
    await updateAgent('researcher', 'hash-1', definition);

    expect(stub.calls[0]?.params).toMatchObject({
      definition: { limits: { cost: { run: 1 }, tools: { calls: 3, seconds: 60 } } },
    });
    expect(stub.calls[0]?.params).not.toHaveProperty('definition.limits.steps');
    expect(stub.calls[1]?.params).not.toHaveProperty('definition.limits');
  });
});

describe('the operations', () => {
  test('get asks for one agent by identifier and parses its detail', async () => {
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => readyAgent() });
    const detail = await getAgentDefinition('researcher');
    expect(stub.calls).toEqual([
      { method: 'bureau.agents.definitions.get', params: { id: 'researcher' } },
    ]);
    expect(detail.hash).toBe('hash-1');
    expect(detail.definition?.card[0]?.id).toBe('cite');
  });

  test('get refuses an answer that is not an agent', async () => {
    stub = installBureauStub({ 'bureau.agents.definitions.get': () => ({ items: [] }) });
    const failure = await getAgentDefinition('researcher').then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
  });

  test('get keeps a key of a skill that this client does not know', async () => {
    const skill = { id: 'cite', name: 'Cite', description: 'Cites', tags: [], futureKey: [1, 2] };
    const agent = readyAgent();
    stub = installBureauStub({
      'bureau.agents.definitions.get': () => ({
        ...agent,
        definition: agent.definition && { ...agent.definition, card: [skill] },
      }),
    });
    const detail = await getAgentDefinition('researcher');
    expect(detail.definition?.card).toEqual([skill]);
  });

  test('list follows the pages to the last, and asks for the largest page', async () => {
    const first = { ...readyAgent(), id: 'one', problem: null };
    stub = installBureauStub({
      'bureau.agents.definitions.list': (params) =>
        params['offset'] === 0
          ? { agents: [first], nextOffset: 100 }
          : { agents: [{ ...first, id: 'two' }], nextOffset: null },
    });
    const listings = await listAgentDefinitions();
    expect(listings.map((listing) => listing.id)).toEqual(['one', 'two']);
    expect(stub.calls.map((call) => call.params)).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
  });

  test('revisions lists the versions that have run', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.revisions': () => ({
        revisions: [revisionFixture('aaaaaaaa11', '2026-10-19T10:00:00.000Z')],
      }),
    });
    const revisions = await listAgentRevisions('researcher');
    expect(revisions).toEqual([revisionFixture('aaaaaaaa11', '2026-10-19T10:00:00.000Z')]);
    expect(stub.calls[0]?.params).toEqual({ id: 'researcher' });
  });

  test('catalog lists the models and tools', async () => {
    stub = installBureauStub({ 'bureau.agents.catalog': () => catalogFixture() });
    const catalog = await getAgentCatalog();
    expect(catalog.models.map((model) => model.model)).toEqual([
      'claude-sonnet-5',
      'claude-haiku-5',
    ]);
    expect(catalog.tools.map((tool) => tool.name)).toEqual(['lookup-order']);
    expect(stub.calls[0]?.params).toEqual({});
  });

  test('catalog keeps the abilities and standing of each model, and drops what it does not read', async () => {
    // A row as Bureau's `modelSchema` leaves it: the keys the editor reads, and others it does not.
    const row = {
      provider: 'anthropic',
      endpoint: 'https://api.anthropic.com',
      model: 'claude-sonnet-5',
      aliases: [{ alias: 'sonnet', resolvesTo: 'claude-sonnet-5' }],
      lifecycle: 'stable',
      modalities: {
        text: { input: true, output: true, sourceForms: [] },
        image: { input: true, output: false, sourceForms: ['base64'] },
      },
      contextWindowTokens: 1_000_000,
      maxOutputTokens: 64_000,
      streaming: true,
      tools: true,
      parallelTools: true,
      structuredOutput: true,
      effort: {
        portable: ['low', 'medium', 'high'],
        nativeMapping: 'native',
        degradesTo: { xhigh: 'high' },
      },
      availability: 'unavailable',
      health: 'healthy',
    };
    stub = installBureauStub({
      'bureau.agents.catalog': () => ({ models: [row], tools: [] }),
    });
    const catalog = await getAgentCatalog();
    expect(catalog.models).toEqual([
      {
        provider: 'anthropic',
        model: 'claude-sonnet-5',
        aliases: [{ alias: 'sonnet', resolvesTo: 'claude-sonnet-5' }],
        lifecycle: 'stable',
        availability: 'unavailable',
        contextWindowTokens: 1_000_000,
        maxOutputTokens: 64_000,
        streaming: true,
        tools: true,
        structuredOutput: true,
        modalities: { text: { input: true }, image: { input: true } },
        effort: { portable: ['low', 'medium', 'high'] },
      },
    ]);
  });

  test('create names the identifier and the definition, and answers the hash', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.create': () => ({ id: 'researcher', hash: 'new-hash' }),
    });
    expect(await createAgent('researcher', definition)).toEqual({
      id: 'researcher',
      hash: 'new-hash',
    });
    expect(stub.calls[0]?.params).toEqual({ id: 'researcher', definition });
  });

  test('update names the hash the caller read, and carries the A2A opt-in the definition states', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.update': () => ({ id: 'researcher', hash: 'hash-2' }),
    });
    await updateAgent('researcher', 'hash-1', { ...definition, a2a: true });
    expect(stub.calls[0]?.params).toEqual({
      id: 'researcher',
      expectedHash: 'hash-1',
      definition: { ...definition, a2a: true },
    });
  });

  test('delete names the hash', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.delete': () => ({ id: 'researcher', hash: 'h-deleted' }),
    });
    const deleted = await deleteAgent('researcher', 'hash-1');
    expect(deleted.hash).toBe('h-deleted');
    expect(stub.calls).toEqual([
      {
        method: 'bureau.agents.definitions.delete',
        params: { id: 'researcher', expectedHash: 'hash-1' },
      },
    ]);
  });
});

describe('hasAvailableModel', () => {
  test('is false for a catalog with no row and for one whose every row is unavailable', () => {
    expect(hasAvailableModel(catalogFixture({ models: [] }))).toBe(false);
    expect(hasAvailableModel(catalogFixture({ models: unkeyedModelFixtures() }))).toBe(false);
  });

  test('is true when one row is not unavailable, whatever the others are', () => {
    expect(
      hasAvailableModel(
        catalogFixture({
          models: [
            ...unkeyedModelFixtures(),
            { provider: 'anthropic', model: 'claude-opus-5', availability: 'unknown' },
          ],
        }),
      ),
    ).toBe(true);
    expect(hasAvailableModel(catalogFixture())).toBe(true);
  });
});

/** The error the Bureau client throws for a fault envelope's `error.data`. */
function wireFault(data: Record<string, unknown>, message = 'It failed.'): HttpClientError {
  const status = typeof data['httpStatus'] === 'number' ? data['httpStatus'] : 500;
  return new HttpClientError(status, message, { data });
}

describe('agentFaultOf', () => {
  test('tells StaleRevision from Conflict although both answer 409', () => {
    const stale = wireFault({ weftCode: 'StaleRevision', httpStatus: 409, currentRevision: 'abc' });
    const taken = wireFault({ weftCode: 'Conflict', httpStatus: 409, reason: 'agent-file-exists' });
    expect(stale.status).toBe(taken.status);
    expect(agentFaultOf(stale)).toEqual({ kind: 'stale', currentHash: 'abc' });
    expect(agentFaultOf(taken)).toEqual({
      kind: 'identifier-taken',
      reason: 'agent-file-exists',
    });
  });

  test('keeps the hash null when a stale answer carries none', () => {
    expect(agentFaultOf(wireFault({ weftCode: 'StaleRevision', httpStatus: 409 }))).toEqual({
      kind: 'stale',
      currentHash: null,
    });
  });

  test('names an identifier that shadows a code-defined agent', () => {
    expect(
      agentFaultOf(
        wireFault({ weftCode: 'Conflict', httpStatus: 409, reason: 'shadows-code-agent' }),
      ),
    ).toEqual({ kind: 'identifier-taken', reason: 'shadows-code-agent' });
  });

  test('treats a Conflict with another reason as an ordinary failure, in the Bureau’s words', () => {
    expect(
      agentFaultOf(wireFault({ weftCode: 'Conflict', httpStatus: 409, reason: 'other' }, 'Busy.')),
    ).toEqual({ kind: 'other', message: 'Busy.' });
  });

  test('sorts NotFound, Forbidden, and a definition that would not load', () => {
    expect(agentFaultOf(wireFault({ weftCode: 'NotFound', httpStatus: 404 }))).toEqual({
      kind: 'not-found',
    });
    expect(agentFaultOf(wireFault({ weftCode: 'Forbidden', httpStatus: 403 }))).toEqual({
      kind: 'forbidden',
    });
    for (const weftCode of ['Unprocessable', 'InvalidParams', 'UnsupportedCapability']) {
      expect(agentFaultOf(wireFault({ weftCode, httpStatus: 422 }, 'Not valid.'))).toEqual({
        kind: 'rejected',
        message: 'Not valid.',
      });
    }
  });

  test('names each issue of an InvalidParams fault after the fault’s own message', () => {
    expect(
      agentFaultOf(
        wireFault(
          {
            weftCode: 'InvalidParams',
            httpStatus: 400,
            issues: [
              {
                code: 'unrecognized_keys',
                path: ['definition'],
                message: 'Unrecognized key: "retries"',
              },
            ],
          },
          'invalid params',
        ),
      ),
    ).toEqual({
      kind: 'rejected',
      message: 'invalid params: definition: Unrecognized key: "retries"',
    });
  });

  test('joins several issues with semicolons, a path with dots, and gives an empty path the message alone', () => {
    expect(
      agentFaultOf(
        wireFault(
          {
            weftCode: 'InvalidParams',
            httpStatus: 400,
            issues: [
              { path: ['definition', 'steps', 0, 'name'], message: 'Required' },
              { path: [], message: 'Unrecognized key: "owner"' },
              { path: ['id'], message: 'Too long' },
            ],
          },
          'invalid params',
        ),
      ),
    ).toEqual({
      kind: 'rejected',
      message:
        'invalid params: definition.steps.0.name: Required; Unrecognized key: "owner"; id: Too long',
    });
  });

  test('keeps the fault’s message alone when an InvalidParams fault carries no issues', () => {
    for (const issues of [undefined, [], 'nope']) {
      expect(
        agentFaultOf(
          wireFault(
            {
              weftCode: 'InvalidParams',
              httpStatus: 400,
              ...(issues === undefined ? {} : { issues }),
            },
            'invalid params',
          ),
        ),
      ).toEqual({ kind: 'rejected', message: 'invalid params' });
    }
  });

  test('sorts an HTTP error with no wire fault code, and an error that is not an HTTP answer', () => {
    expect(agentFaultOf(new HttpClientError(502, 'Bad gateway'))).toEqual({
      kind: 'other',
      message: 'Bad gateway',
    });
    expect(agentFaultOf(new TypeError('Failed to fetch'))).toEqual({
      kind: 'other',
      message: 'Failed to fetch',
    });
    expect(agentFaultOf('nope')).toEqual({ kind: 'other', message: 'The server did not answer.' });
  });

  test('reads the faults the stub puts on the wire, end to end through the client', async () => {
    stub = installBureauStub({
      'bureau.agents.definitions.update': () => {
        throw faults.stale('current-hash');
      },
      'bureau.agents.definitions.create': () => {
        throw faults.taken('shadows-code-agent');
      },
      'bureau.agents.definitions.delete': () => {
        throw faults.notFound('researcher');
      },
    });
    const caught = async (call: Promise<unknown>) =>
      agentFaultOf(
        await call.then(
          () => undefined,
          (error: unknown) => error,
        ),
      );
    expect(await caught(updateAgent('researcher', 'hash-1', definition))).toEqual({
      kind: 'stale',
      currentHash: 'current-hash',
    });
    expect(await caught(createAgent('assistant', definition))).toEqual({
      kind: 'identifier-taken',
      reason: 'shadows-code-agent',
    });
    expect(await caught(deleteAgent('researcher', 'hash-1'))).toEqual({ kind: 'not-found' });
  });
});
