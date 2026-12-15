/**
 * COR-1559 — `bureau.agents.models` lists the models an agent allows a session to be switched to,
 * and the model its next step would use with no override: for a code-defined agent by the kind of
 * generation profile it has, and for a file agent by its `model` and its optional `models` list.
 */
import {
  type BackendDescriptor,
  createAgent,
  createLazyAgent,
  withBackendDescriptors,
} from '@lostgradient/operative';
import { afterEach, describe, expect, it } from 'bun:test';

import { agentFileText, KNOWN_MODEL } from '../../testing/agent-file-fixtures.test-support.ts';
import { callAs, disposeServed, serve } from './agent-definitions-fixtures.test-support.ts';
import { rpc } from './management-fixtures.test-support.ts';
import { createVendorCatalog } from '../../testing/vendor-catalog.test-support';

afterEach(disposeServed);

const catalogRows = createVendorCatalog().descriptors;
const rowOf = (provider: string, model: string): BackendDescriptor => {
  const row = catalogRows.find((entry) => entry.provider === provider && entry.model === model);
  if (row === undefined) throw new Error(`The catalog has no ${provider}/${model}.`);
  return row;
};
const OPUS_5_5 = rowOf('anthropic', 'claude-opus-5-5');
const OPUS_5 = rowOf('anthropic', 'claude-opus-5');
const GPT = rowOf('openai', 'gpt-4.1');

const answer = async () => ({ content: 'a', toolCalls: [] as never[] });

function agents() {
  return {
    alpha: createAgent({ name: 'alpha', generate: answer }),
    // Names two candidates the catalog holds and one it does not.
    choosy: createAgent({
      name: 'choosy',
      generate: withBackendDescriptors(answer, [OPUS_5_5]),
      allowedCandidates: [
        { provider: 'anthropic', model: 'claude-opus-5-5' },
        { provider: 'openai', model: 'gpt-4.1' },
        { provider: 'openai', model: 'not-in-the-catalog' },
      ],
    }),
    fixed: createAgent({ name: 'fixed', generate: withBackendDescriptors(answer, [OPUS_5]) }),
    routed: createAgent({
      name: 'routed',
      generate: withBackendDescriptors(answer, [OPUS_5, GPT]),
    }),
  };
}

type ModelsResult = {
  selectable: boolean;
  models: Array<{
    provider: string;
    model: string;
    displayName: string;
    denied?: true;
    unavailable?: true;
  }>;
  default: { provider: string; model: string } | null;
};

async function modelsOf(served: Awaited<ReturnType<typeof serve>>, agentName: string) {
  const body = await callAs(served.local, 'bureau.agents.models', { agentName });
  return { body, result: body.result as unknown as ModelsResult };
}

describe('bureau.agents.models for a code-defined agent', () => {
  it('lists a selectable agent’s allowedCandidates that the catalog holds, with the default its generate attaches', async () => {
    const served = await serve({ agents: agents() });

    const { result } = await modelsOf(served, 'choosy');

    expect(result).toEqual({
      selectable: true,
      models: [
        { provider: 'anthropic', model: 'claude-opus-5-5', displayName: 'claude-opus-5-5' },
        { provider: 'openai', model: 'gpt-4.1', displayName: 'gpt-4.1' },
      ],
      default: { provider: 'anthropic', model: 'claude-opus-5-5' },
    });
  });

  it('lists the whole catalog for a selectable profile that names no candidates', async () => {
    const everything = createLazyAgent(
      async () => createAgent({ name: 'everything', generate: answer }),
      {
        label: 'everything',
        generationProfile: {
          mode: 'selectable',
          revision: 1,
          projection: 'privileged',
          descriptors: [],
          freshness: '2026-10-22T00:00:00.000Z',
          selector: 'unavailable',
        },
      },
    );
    const served = await serve({ agents: { ...agents(), everything } });

    const { result } = await modelsOf(served, 'everything');

    expect(result.selectable).toBe(true);
    expect(result.default).toBeNull();
    expect(result.models.map((choice) => `${choice.provider}/${choice.model}`).toSorted()).toEqual(
      catalogRows
        .filter((row) => row.lifecycle !== 'retired')
        .map((row) => `${row.provider}/${row.model}`)
        .toSorted(),
    );
  });

  it('reports a fixed agent as not selectable, with its one model as the model and the default', async () => {
    const served = await serve({ agents: agents() });

    const { result } = await modelsOf(served, 'fixed');

    expect(result).toEqual({
      selectable: false,
      models: [{ provider: 'anthropic', model: 'claude-opus-5', displayName: 'claude-opus-5' }],
      default: { provider: 'anthropic', model: 'claude-opus-5' },
    });
  });

  it('reports a routed agent as not selectable, with no models and no default', async () => {
    const served = await serve({ agents: agents() });

    const { result } = await modelsOf(served, 'routed');

    expect(result).toEqual({ selectable: false, models: [], default: null });
  });

  it('reports an opaque agent as not selectable, with no models and no default', async () => {
    const served = await serve({ agents: agents() });

    const { result } = await modelsOf(served, 'alpha');

    expect(result).toEqual({ selectable: false, models: [], default: null });
  });
});

describe('bureau.agents.models for a file agent', () => {
  it('is selectable with the whole catalog when the file lists no models, and defaults to its model', async () => {
    const served = await serve();
    await served.put('picker.md', agentFileText({ model: KNOWN_MODEL }));
    await served.bureau.agents.refresh();

    const { result } = await modelsOf(served, 'picker');

    expect(result.selectable).toBe(true);
    expect(result.default).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(result.models.map((choice) => `${choice.provider}/${choice.model}`).toSorted()).toEqual(
      served.bureau.models
        .catalog()
        .descriptors.filter((row) => row.lifecycle !== 'retired')
        .map((row) => `${row.provider}/${row.model}`)
        .toSorted(),
    );
  });

  it('lists an expired ChatGPT plan model as disabled and hides the same model after sign-out', async () => {
    const served = await serve();
    await served.put('picker.md', agentFileText({ model: KNOWN_MODEL }));
    await served.bureau.agents.refresh();
    const expired = {
      ...GPT,
      provider: 'chatgpt',
      availability: 'unavailable',
      showWhileUnavailable: true,
    } as const;
    served.bureau.models.replace([...catalogRows, expired]);

    const waiting = await modelsOf(served, 'picker');
    expect(waiting.result.models).toContainEqual({
      provider: expired.provider,
      model: expired.model,
      displayName: expired.model,
      unavailable: true,
    });

    const { showWhileUnavailable, ...signedOut } = expired;
    void showWhileUnavailable;
    served.bureau.models.replace([...catalogRows, signedOut]);
    const after = await modelsOf(served, 'picker');
    expect(after.result.models.some((model) => model.provider === 'chatgpt')).toBe(false);
  });

  it('lists the listed models the catalog holds, in the order the file lists them', async () => {
    const served = await serve();
    await served.put(
      'picker.md',
      agentFileText({
        model: KNOWN_MODEL,
        models: `[openai/gpt-4.1, ${KNOWN_MODEL}, openai/not-in-the-catalog]`,
      }),
    );
    await served.bureau.agents.refresh();

    const { result } = await modelsOf(served, 'picker');

    expect(result).toEqual({
      selectable: true,
      models: [
        { provider: 'openai', model: 'gpt-4.1', displayName: 'gpt-4.1' },
        { provider: 'anthropic', model: 'claude-opus-5-5', displayName: 'claude-opus-5-5' },
      ],
      default: { provider: 'anthropic', model: 'claude-opus-5-5' },
    });
  });

  it('reports the default as the catalog row an alias resolves to, not the frontmatter string', async () => {
    const served = await serve();
    await served.put(
      'picker.md',
      agentFileText({ model: 'anthropic/opus', models: '[anthropic/opus, openai/gpt-4.1]' }),
    );
    await served.bureau.agents.refresh();

    const { result } = await modelsOf(served, 'picker');

    expect(result.default).toEqual({ provider: 'anthropic', model: 'claude-opus-4-8' });
    expect(result.models[0]).toEqual({
      provider: 'anthropic',
      model: 'claude-opus-4-8',
      displayName: 'claude-opus-4-8',
    });
  });
});

describe('bureau.agents.models under the model policy (COR-1996)', () => {
  const policy = { deployment: { deniedModels: ['gpt-4.1'] }, policyRevision: 2 };

  it('marks a file agent’s forbidden models denied and leaves the others unmarked', async () => {
    const served = await serve({ overrides: { modelPolicy: policy } });
    await served.put(
      'picker.md',
      agentFileText({ model: KNOWN_MODEL, models: `[${KNOWN_MODEL}, openai/gpt-4.1]` }),
    );
    await served.bureau.agents.refresh();

    const { result } = await modelsOf(served, 'picker');

    expect(result.models).toEqual([
      { provider: 'anthropic', model: 'claude-opus-5-5', displayName: 'claude-opus-5-5' },
      { provider: 'openai', model: 'gpt-4.1', displayName: 'gpt-4.1', denied: true },
    ]);
  });

  it('marks a code agent’s forbidden candidate denied, and marks none when no policy is set', async () => {
    const governed = await serve({ agents: agents(), overrides: { modelPolicy: policy } });
    const open = await serve({ agents: agents() });

    const marked = await modelsOf(governed, 'choosy');
    const plain = await modelsOf(open, 'choosy');

    expect(marked.result.models.map((choice) => choice.denied)).toEqual([undefined, true]);
    expect(plain.result.models.some((choice) => 'denied' in choice)).toBe(false);
  });
});

describe('bureau.agents.models access', () => {
  it('answers an unknown agent as not found', async () => {
    const served = await serve();

    const body = await callAs(served.local, 'bureau.agents.models', { agentName: 'nobody' });

    expect(body.error?.data).toMatchObject({
      weftCode: 'NotFound',
      resource: 'agent',
      identifier: 'nobody',
    });
  });

  it('asks only that the caller be authenticated: a caller with no scope reads any listed agent', async () => {
    const served = await serve({ agents: agents() });

    const body = await rpc(
      served.keyed,
      'bureau.agents.models',
      { agentName: 'alpha' },
      'alice-key',
    );

    expect(body.error).toBeUndefined();
    expect(body.result?.['selectable']).toBe(false);
  });

  // COR-1904: a caller without `bureau.agents:read` used to be told about any listed agent; now
  // an agent outside the A2A opt-in is as unknown to it as a name the deployment does not have.
  it('describes a code agent outside the A2A allowlist only to a caller holding bureau.agents:read', async () => {
    const served = await serve({ agents: agents() });
    const asKey = (key: string) =>
      rpc(served.keyed, 'bureau.agents.models', { agentName: 'fixed' }, key);

    const reader = await asKey('agents-reader-key');
    expect(reader.error).toBeUndefined();
    expect(reader.result?.['selectable']).toBe(false);
    for (const key of ['alice-key', 'agents-writer-key']) {
      const body = await asKey(key);
      expect([key, body.error?.data]).toMatchObject([
        key,
        { weftCode: 'NotFound', resource: 'agent' },
      ]);
    }
    const unknown = await rpc(
      served.keyed,
      'bureau.agents.models',
      { agentName: 'nobody' },
      'alice-key',
    );
    expect(unknown.error?.data).toMatchObject({ weftCode: 'NotFound', resource: 'agent' });
  });

  it('describes an agent file that has not opted into A2A only to a caller holding bureau.agents:read', async () => {
    const served = await serve();
    await served.put('drafted.md', agentFileText({ model: KNOWN_MODEL }));
    await served.bureau.agents.refresh();
    const asKey = (key: string) =>
      rpc(served.keyed, 'bureau.agents.models', { agentName: 'drafted' }, key);

    const stranger = await asKey('alice-key');
    expect(stranger.error?.data).toMatchObject({ weftCode: 'NotFound', resource: 'agent' });
    const reader = await asKey('agents-reader-key');
    expect(reader.error).toBeUndefined();
    expect(reader.result?.['selectable']).toBe(true);
  });

  it('refuses a request that names no agent, or a key it does not declare', async () => {
    const served = await serve();

    const missing = await callAs(served.local, 'bureau.agents.models', {});
    const extra = await callAs(served.local, 'bureau.agents.models', {
      agentName: 'alpha',
      principal: 'someone',
    });

    expect(missing.error?.data).toMatchObject({ weftCode: 'InvalidParams' });
    expect(extra.error?.data).toMatchObject({ weftCode: 'InvalidParams' });
  });
});
