/**
 * COR-3235: rows a handler's `hiddenModels` withholds from a caller are answered as rows the catalog
 * lacks by every operation that lists models, and a file agent that names one reads as naming a
 * model nobody has.
 */
import { createAgent } from '@lostgradient/operative';
import { afterEach, describe, expect, test } from 'bun:test';

import { describeAgentModelsFor } from '../../agent-models.ts';
import { startFileBureau } from '../../testing/agent-file-bureau.test-support.ts';
import { startTaskFrom } from '../../test/task-start-request.ts';
import { OPUS_5, OPUS_5_5 } from '../../testing/model-override.test-support.ts';
import { ANONYMOUS_LOCAL_OWNER } from '../../index.ts';
import { createVendorCatalog } from '../../testing/vendor-catalog.test-support.ts';
import { createBureauHandler } from '../create-bureau-handler.ts';

const rows = createVendorCatalog().descriptors;
const openai = rows.find((row) => row.provider === 'openai')!;
const hidesAnthropic = (row: { readonly provider: string }) => row.provider === 'anthropic';
const generate = async () => ({ content: 'ok', toolCalls: [] });

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function serving(hidden: boolean) {
  const harness = await startFileBureau({
    agents: {
      picker: createAgent({
        name: 'picker',
        generate,
        allowedCandidates: [OPUS_5_5, { provider: openai.provider, model: openai.model }],
      }),
    },
    overrides: {
      id: 'hidden-models',
      // So that a rename, which takes a definition, reaches the model's check.
      savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true },
      models: { catalog: rows },
      attention: (hides) =>
        hides?.(OPUS_5) === true
          ? [{ kind: 'no-provider', area: 'providers', at: null, provider: null }]
          : [],
    },
  });
  const { bureau } = harness;
  cleanups.push(() => harness.dispose());
  const handler = createBureauHandler(bureau, {
    unauthenticatedAccess: 'allow',
    ...(hidden ? { hiddenModels: async () => hidesAnthropic } : {}),
  });
  const call = async (method: string, params: object = {}) => {
    const response = await handler(
      new Request('http://127.0.0.1/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    return (await response.json()) as { result?: Record<string, unknown>; error?: unknown };
  };
  return { bureau, call };
}

const reads = [
  ['bureau.agents.catalog', {}],
  ['bureau.decisions.models', {}],
  ['bureau.agents.definitions.get', { id: 'picker' }],
  ['bureau.health.attention', {}],
] as const;

describe('a handler that withholds rows from its caller', () => {
  test('lists none of them, and lists them all without one', async () => {
    const withheld = await serving(true);
    const open = await serving(false);
    for (const [method, params] of reads) {
      const answered = await withheld.call(method, params);
      expect(answered.error, method).toBeUndefined();
      const seen = JSON.stringify(answered.result);
      if (method === 'bureau.health.attention') {
        expect(seen).toContain('no-provider');
        const unfiltered = await open.call(method, params);
        expect(JSON.stringify(unfiltered.result)).not.toContain('no-provider');
        continue;
      }
      // The code agent's definition still lists what it can run, without the withheld row.
      expect(seen, method).not.toContain(`"provider":"anthropic"`);
      expect(seen, method).not.toContain(`anthropic/`);
      const unfiltered = await open.call(method, params);
      expect(JSON.stringify(unfiltered.result), method).toContain('anthropic');
    }
  });

  test('has no models for a file on a withheld one, and leaves it out of another’s list', async () => {
    const { bureau, call } = await serving(true);
    const open = createBureauHandler(bureau, { unauthenticatedAccess: 'allow' });
    const create = async (id: string, model: string) => {
      const created = await open(
        new Request('http://127.0.0.1/jsonrpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'bureau.agents.definitions.create',
            params: {
              id,
              definition: {
                name: id,
                model,
                models: [
                  `anthropic/${OPUS_5_5.model}`,
                  `anthropic/${OPUS_5.model}`,
                  `openai/${openai.model}`,
                ],
                instructions: 'Answer.',
              },
            },
          }),
        }),
      );
      expect(await created.json()).not.toHaveProperty('error');
    };
    await create('named', `anthropic/${OPUS_5_5.model}`);
    await create('open', `openai/${openai.model}`);
    const withheld = await call('bureau.agents.models', { agentName: 'named' });
    const unknown = await call('bureau.agents.models', { agentName: 'nobody' });
    expect(JSON.stringify(withheld).replaceAll('named', 'nobody')).toBe(JSON.stringify(unknown));
    const answered = await call('bureau.agents.models', { agentName: 'open' });
    expect(answered.error).toBeUndefined();
    const models = answered.result!['models'] as { provider: string; model: string }[];
    expect(models.filter(hidesAnthropic)).toEqual([]);
    // A code agent's candidates are a list too.
    const code = await call('bureau.agents.models', { agentName: 'picker' });
    const candidates = code.result!['models'] as typeof models;
    expect(candidates.filter(hidesAnthropic)).toEqual([]);
  });

  test('refuses a switch to one as it refuses a model the catalog lacks', async () => {
    const { bureau, call } = await serving(true);
    const run = await startTaskFrom(bureau, {
      input: 'go',
      agentName: 'picker',
      principal: ANONYMOUS_LOCAL_OWNER,
    });
    const { contextId } = run;
    await run.result();
    const steered = await call('bureau.contexts.steer', {
      contextId,
      commandId: 'switch',
      override: { provider: 'anthropic', model: OPUS_5_5.model },
    });
    const unknown = await call('bureau.contexts.steer', {
      contextId,
      commandId: 'unknown',
      override: { provider: 'anthropic', model: 'no-such-model' },
    });
    const withoutTime = (answer: unknown) =>
      JSON.stringify(answer).replace(/"failedAt":"[^"]*"/, '"failedAt":""');
    expect(withoutTime(steered)).toBe(withoutTime(unknown));
    // Both are recorded as commands: reusing either identifier answers the same way.
    const reuse = async (commandId: string) =>
      withoutTime(
        await call('bureau.contexts.steer', {
          contextId,
          commandId,
          override: { provider: openai.provider, model: openai.model },
        }),
      );
    const alike = (answer: string, commandId: string, model: string) =>
      answer.replaceAll(commandId, 'command').replaceAll(model, 'model');
    const kept = alike(await reuse('switch'), 'switch', OPUS_5_5.model);
    expect(kept).toContain('requested-value-mismatch');
    expect(kept.replace(/"requestedAt":"[^"]*"/, '')).toBe(
      alike(await reuse('unknown'), 'unknown', 'no-such-model').replace(
        /"requestedAt":"[^"]*"/,
        '',
      ),
    );
    const steering = await bureau.contexts.steering(contextId);
    expect(steering?.model).toBeNull();
  });

  test('answers an exact retry as it answered first, whatever the grant is by then', async () => {
    const { bureau } = await serving(false);
    const access = { granted: true };
    const handler = createBureauHandler(bureau, {
      unauthenticatedAccess: 'allow',
      hiddenModels: async () => (access.granted ? undefined : hidesAnthropic),
    });
    const run = await startTaskFrom(bureau, {
      input: 'go',
      agentName: 'picker',
      principal: ANONYMOUS_LOCAL_OWNER,
    });
    await run.result();
    const steer = async (commandId: string, model: string, provider = 'anthropic') => {
      const response = await handler(
        new Request('http://127.0.0.1/jsonrpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'bureau.contexts.steer',
            params: { contextId: run.contextId, commandId, override: { provider, model } },
          }),
        }),
      );
      return (await response.json()) as { result: { outcome: string; conflict?: object } };
    };
    const outcomeOf = async (...command: Parameters<typeof steer>) => {
      const { result } = await steer(...command);
      return result.outcome;
    };

    // Admitted with the grant, then retried without it.
    expect(await outcomeOf('had', OPUS_5_5.model)).toBe('accepted');
    access.granted = false;
    expect(await outcomeOf('had', OPUS_5_5.model)).toBe('replayed');
    // A request that really is another one still conflicts.
    expect(await outcomeOf('had', openai.model, openai.provider)).toBe('conflict');
    expect(await outcomeOf('had', OPUS_5.model)).toBe('conflict');

    // Refused without the grant, then retried with it.
    const refused = await steer('lacked', OPUS_5.model);
    expect(refused.result.outcome).toBe('rejected');
    access.granted = true;
    expect(await steer('lacked', OPUS_5.model)).toEqual(refused);
  });

  test('replays a command recorded under the name with a space after it', async () => {
    const { bureau, call } = await serving(true);
    const run = await startTaskFrom(bureau, {
      input: 'go',
      agentName: 'picker',
      principal: ANONYMOUS_LOCAL_OWNER,
    });
    await run.result();
    // As a switch to a withheld model was recorded before this.
    const recorded = await bureau.contexts.steer(run.contextId, {
      id: 'old',
      principal: ANONYMOUS_LOCAL_OWNER,
      requestedValue: {
        target: 'model',
        override: `${OPUS_5_5.model} `,
        provider: 'anthropic',
      },
    });
    expect(recorded.outcome).toBe('rejected');
    const retried = await call('bureau.contexts.steer', {
      contextId: run.contextId,
      commandId: 'old',
      override: { provider: 'anthropic', model: OPUS_5_5.model },
    });
    expect(retried.result?.['outcome']).toBe('rejected');
  });

  test('leaves a code agent’s withheld candidate out', () => {
    const one = createAgent({ name: 'one', generate, allowedCandidates: [OPUS_5] });
    expect(describeAgentModelsFor(hidesAnthropic, one, rows).models).toEqual([]);
  });

  test('judges a write naming one as a write naming a model nothing has', async () => {
    const { bureau, call } = await serving(true);
    const held = OPUS_5_5.model;
    const definition = (model: string) => ({
      name: 'Probe',
      model: `anthropic/${model}`,
      instructions: 'Answer.',
    });
    const kept = await call('bureau.agents.definitions.create', {
      id: 'kept',
      definition: { name: 'Kept', model: `openai/${openai.model}`, instructions: 'Answer.' },
    });
    const hash = kept.result?.['hash'];
    expect(hash).toBeString();
    const overrides = await call('bureau.agents.overrides.get', { id: 'picker' });
    const writes: readonly [string, (model: string) => object][] = [
      ['bureau.agents.definitions.create', (m) => ({ id: 'probe', definition: definition(m) })],
      [
        'bureau.agents.definitions.update',
        (m) => ({ id: 'kept', expectedHash: hash, definition: definition(m) }),
      ],
      [
        'bureau.agents.definitions.rename',
        (m) => ({ id: 'kept', to: 'moved', expectedHash: hash, definition: definition(m) }),
      ],
      ['bureau.agents.try', (m) => ({ definition: definition(m), message: 'hello' })],
      [
        'bureau.agents.overrides.update',
        (m) => ({
          id: 'picker',
          expectedHash: overrides.result?.['hash'],
          overrides: { model: `anthropic/${m}` },
        }),
      ],
      [
        'bureau.settings.update',
        (m) => ({ expectedRevision: 0, patch: { 'decisions.model': `anthropic/${m}` } }),
      ],
      [
        'bureau.settings.update',
        (m) => ({ expectedRevision: 0, patch: { 'context.summarizerModel': `anthropic/${m}` } }),
      ],
    ];
    for (const [method, params] of writes) {
      const answered = await call(method, params(held));
      const unknown = await call(method, params('no-such-model'));
      expect(unknown.error, method).toBeDefined();
      expect(JSON.stringify(answered).replaceAll(held, 'no-such-model'), method).toBe(
        JSON.stringify(unknown),
      );
    }
    expect(bureau.agents.list().map((agent) => agent.id)).not.toContain('probe');
    const settings = await bureau.settings.get();
    expect(settings.values['decisions.model']).toBeUndefined();
  });

  test('leaves a model the catalog does not serve to the write that resolves it', async () => {
    // A Codex model is no catalog row, so withholding rows says nothing about it.
    const definition = {
      name: 'Coder',
      model: 'codex/anything',
      instructions: 'One.',
      codex: { workingDirectory: '/tmp' },
    };
    const params = { id: 'coder', definition };
    const hiding = await serving(true);
    const open = await serving(false);
    const withheld = await hiding.call('bureau.agents.definitions.create', params);
    const read = await open.call('bureau.agents.definitions.create', params);
    expect(withheld).toEqual(read);
  });

  test('lets a definition keep the withheld model its file already names', async () => {
    const { bureau, call } = await serving(true);
    const open = createBureauHandler(bureau, { unauthenticatedAccess: 'allow' });
    const definition = { name: 'Held', model: `anthropic/${OPUS_5_5.model}`, instructions: 'One.' };
    const written = await open(
      new Request('http://127.0.0.1/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'bureau.agents.definitions.create',
          params: { id: 'held', definition },
        }),
      }),
    );
    const { result } = (await written.json()) as { result: { hash: string } };
    const updated = await call('bureau.agents.definitions.update', {
      id: 'held',
      expectedHash: result.hash,
      definition: { ...definition, instructions: 'Two.' },
    });
    expect(updated.error).toBeUndefined();
  });
});
