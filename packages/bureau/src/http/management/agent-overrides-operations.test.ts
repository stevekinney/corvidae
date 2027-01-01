/**
 * COR-2009 — a built-in agent's saved overrides over the wire: `bureau.agents.overrides.get` and
 * `.update`, and the versions they make as `bureau.agents.versions.list` and `.restore` show them,
 * each save audited. `alpha` is the harness's code agent, defined by the host, so it is built in.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { createAgent } from '@lostgradient/operative';

import { demoPlugin, seen } from '../../testing/demo-plugin-agents.test-support.ts';
import { lookupTool } from '../../testing/agent-file-fixtures.test-support.ts';
import {
  callAs,
  disposeServed,
  listOf,
  seed,
  serve,
  type Served,
} from './agent-definitions-fixtures.test-support.ts';

afterEach(async () => {
  await disposeServed();
  seen.length = 0;
});

async function currentHash(served: Served, id = 'alpha'): Promise<string> {
  const response = await callAs(served.owner, 'bureau.agents.overrides.get', { id });
  expect(response.error).toBeUndefined();
  return (response.result as { hash: string }).hash;
}

async function save(served: Served, overrides: Record<string, unknown>) {
  return callAs(served.owner, 'bureau.agents.overrides.update', {
    id: 'alpha',
    expectedHash: await currentHash(served),
    overrides,
  });
}

describe('bureau.agents.overrides', () => {
  it('reads an agent nobody changed as no overrides and no version, with no versions listed', async () => {
    const served = await serve();
    const response = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'alpha' });

    expect(response.result).toMatchObject({
      id: 'alpha',
      version: null,
      overrides: {
        instructions: null,
        tools: null,
        approvals: null,
        guardrails: null,
        interceptors: null,
        limits: null,
        model: null,
        models: null,
        effort: null,
      },
    });
    const versions = await callAs(served.owner, 'bureau.agents.versions.list', { id: 'alpha' });
    expect(versions.error).toBeUndefined();
    expect(listOf(versions, 'versions')).toEqual([]);
  });

  it('serves the agent’s own tools beside the overrides, so a tool the overrides removed can be added back', async () => {
    const served = await serve({
      agents: {
        alpha: createAgent({
          name: 'alpha',
          generate: async () => ({ content: 'alpha', toolCalls: [] }),
          tools: { 'lookup-order': lookupTool },
        }),
      },
    });
    const before = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'alpha' });
    expect(before.result).toMatchObject({ ownTools: ['lookup-order'], overrides: { tools: null } });

    const saved = await save(served, { tools: [] });
    expect(saved.error).toBeUndefined();

    const after = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'alpha' });
    expect(after.result).toMatchObject({ ownTools: ['lookup-order'], overrides: { tools: [] } });
    // The detail shows the tools in force, which no longer hold the removed one.
    const detail = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'alpha' });
    expect(detail.result).toMatchObject({ codeDefinition: { tools: [] } });
  });

  it('saves each change as the next version, listed newest first with its overrides', async () => {
    const served = await serve();
    const first = await save(served, { tools: ['lookup-order'], limits: { steps: 20 } });
    expect(first.result).toMatchObject({ id: 'alpha', version: 1 });
    const second = await save(served, {
      tools: ['lookup-order'],
      approvals: { 'lookup-order': 'always' },
      limits: { steps: 20, cost: { run: 2 } },
    });
    expect(second.result).toMatchObject({ version: 2 });

    const versions = listOf(
      await callAs(served.owner, 'bureau.agents.versions.list', { id: 'alpha' }),
      'versions',
    );
    expect(versions.map((entry) => [entry['revision'], entry['changedKeys']])).toEqual([
      [2, ['approvals', 'limits']],
      [1, ['tools', 'limits']],
    ]);
    expect(versions[0]).toMatchObject({
      hash: (second.result as { hash: string }).hash,
      savedBy: 'anonymous:local',
      owner: 'anonymous:local',
      definition: null,
      referenceDigests: null,
      overrides: {
        tools: ['lookup-order'],
        approvals: { 'lookup-order': 'always' },
        limits: { steps: 20, cost: { run: 2 } },
        model: null,
      },
    });
    const now = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'alpha' });
    expect(now.result).toMatchObject({ version: 2, overrides: { limits: { steps: 20 } } });
  });

  it('overrides only the limits a save states, and treats a limit left out or null as not overridden', async () => {
    const served = await serve();
    await save(served, { limits: { steps: null, cost: { run: 2 }, tools: null } });
    const now = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'alpha' });
    expect(now.result).toMatchObject({ version: 1, overrides: { limits: { cost: { run: 2 } } } });
    const stored = (now.result as { overrides: { limits: Record<string, unknown> } }).overrides;
    expect(Object.keys(stored.limits)).toEqual(['cost']);

    // Saving no limit at all is not an override of limits: it removes them.
    await save(served, { limits: { steps: null } });
    const cleared = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'alpha' });
    expect(cleared.result).toMatchObject({ overrides: { limits: null } });
  });

  it('saves, serves and versions the interceptors of a running plugin’s agent, and refuses an id no plugin contributes', async () => {
    const served = await serve({
      overrides: {
        plugins: [
          demoPlugin({
            interceptors: [{ name: 'watch', onStep: { handler: async () => {}, replay: 'safe' } }],
          }),
        ],
      },
    });
    const update = async (interceptors: string[] | null) =>
      callAs(served.owner, 'bureau.agents.overrides.update', {
        id: 'demo:echo',
        expectedHash: await currentHash(served, 'demo:echo'),
        overrides: { interceptors },
      });

    const refused = await update(['demo:missing']);
    expect(refused.error?.data).toMatchObject({ httpStatus: 422 });
    const saved = await update(['demo:watch']);
    expect(saved.result).toMatchObject({ id: 'demo:echo', version: 1 });

    const now = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'demo:echo' });
    expect(now.result).toMatchObject({ overrides: { interceptors: ['demo:watch'] } });
    const versions = listOf(
      await callAs(served.owner, 'bureau.agents.versions.list', { id: 'demo:echo' }),
      'versions',
    );
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      changedKeys: ['interceptors'],
      overrides: { interceptors: ['demo:watch'], guardrails: null },
    });
    // `null` removes the set, as it does any other key.
    await update(null);
    const cleared = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'demo:echo' });
    expect(cleared.result).toMatchObject({ overrides: { interceptors: null } });
  });

  it('refuses the old override keys and the old field names', async () => {
    const served = await serve();
    for (const overrides of [
      { stepLimit: 5 },
      { costBudget: { perRunUsd: 1 } },
      { toolBudget: { maxCalls: 1 } },
      { limits: { cost: { perRunUsd: 1 } } },
    ]) {
      const response = await save(served, overrides);
      expect([JSON.stringify(overrides), response.error?.data?.httpStatus]).toEqual([
        JSON.stringify(overrides),
        400,
      ]);
    }
  });

  it('restores a version as a new one and leaves the others listed', async () => {
    const served = await serve();
    await save(served, { limits: { steps: 20 } });
    await save(served, { limits: { steps: 20 }, tools: ['lookup-order'] });

    const restored = await callAs(served.owner, 'bureau.agents.versions.restore', {
      id: 'alpha',
      revision: 1,
      expectedHash: await currentHash(served),
    });

    expect(restored.error).toBeUndefined();
    expect(restored.result).toMatchObject({ id: 'alpha', revision: 3 });
    const versions = listOf(
      await callAs(served.owner, 'bureau.agents.versions.list', { id: 'alpha' }),
      'versions',
    );
    expect(versions.map((entry) => entry['revision'])).toEqual([3, 2, 1]);
    expect(versions[0]).toMatchObject({ overrides: { limits: { steps: 20 }, tools: null } });
  });

  it('audits every save and restore that made a version, naming the versions and the tools', async () => {
    const served = await serve();
    await save(served, { limits: { steps: 20 } });
    await save(served, { limits: { steps: 20 }, tools: ['lookup-order'] });
    // Saving the same overrides makes no version and no entry.
    await save(served, { limits: { steps: 20 }, tools: ['lookup-order'] });
    await callAs(served.owner, 'bureau.agents.versions.restore', {
      id: 'alpha',
      revision: 1,
      expectedHash: await currentHash(served),
    });

    const page = await served.bureau.audit.query({ runId: 'agent:alpha', type: 'agent.updated' });
    expect(page.records.map((record) => [record.principal, record.detail])).toEqual([
      ['anonymous:local', { agentName: 'alpha', revision: 1, changedKeys: 'limits' }],
      [
        'anonymous:local',
        {
          agentName: 'alpha',
          revision: 2,
          previousRevision: 1,
          changedKeys: 'tools',
          toolsAdded: 'lookup-order',
        },
      ],
      [
        'anonymous:local',
        {
          agentName: 'alpha',
          revision: 3,
          previousRevision: 2,
          changedKeys: 'tools',
          toolsRemoved: 'lookup-order',
        },
      ],
    ]);
  });

  it('refuses a stale save with the current hash and writes nothing', async () => {
    const served = await serve();
    const before = await currentHash(served);
    await save(served, { limits: { steps: 20 } });

    const stale = await callAs(served.owner, 'bureau.agents.overrides.update', {
      id: 'alpha',
      expectedHash: before,
      overrides: { limits: { steps: 30 } },
    });

    expect(stale.error?.data).toMatchObject({
      expectedRevision: before,
      currentRevision: await currentHash(served),
    });
    expect(
      listOf(
        await callAs(served.owner, 'bureau.agents.versions.list', { id: 'alpha' }),
        'versions',
      ),
    ).toHaveLength(1);
  });

  it('refuses a save that names an earlier version of the same overrides (COR-3748)', async () => {
    const served = await serve();
    const none = await currentHash(served);
    const update = (expectedHash: unknown, expectedVersion: unknown, overrides: object) =>
      callAs(served.owner, 'bureau.agents.overrides.update', {
        id: 'alpha',
        expectedHash,
        expectedVersion,
        overrides,
      });

    const first = await update(none, null, { limits: { steps: 20 } });
    expect(first.result).toMatchObject({ version: 1 });
    const back = await update(first.result?.['hash'], 1, {});
    expect(back.result).toMatchObject({ hash: none, version: 2 });

    const refused = await update(none, null, { limits: { steps: 20 } });
    expect(refused.error?.data).toMatchObject({ httpStatus: 409, currentRevision: none });
  });

  it('refuses an agent file and an unknown agent, and a tool the deployment lacks', async () => {
    const served = await serve();
    await seed(served);

    const file = await callAs(served.owner, 'bureau.agents.overrides.update', {
      id: 'researcher',
      expectedHash: 'x',
      overrides: { limits: { steps: 5 } },
    });
    expect(file.error?.data).toMatchObject({ reason: 'agent-file-read-only' });
    const read = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'researcher' });
    expect(read.error?.data?.httpStatus).toBe(404);
    const unknown = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'nobody' });
    expect(unknown.error?.data?.httpStatus).toBe(404);

    const tool = await save(served, { tools: ['wire-money'] });
    expect(tool.error?.data).toMatchObject({ reason: 'unknown-tool' });
    // A file agent's versions are still its file's.
    const versions = listOf(
      await callAs(served.owner, 'bureau.agents.versions.list', { id: 'researcher' }),
      'versions',
    );
    expect(versions[0]).toMatchObject({
      overrides: null,
      definition: { model: expect.any(String) },
    });
  });
});

describe('bureau.agents.overrides on a plugin’s code agent (COR-2228)', () => {
  const saveFor = async (served: Served, id: string, overrides: Record<string, unknown>) =>
    callAs(served.owner, 'bureau.agents.overrides.update', {
      id,
      expectedHash: await currentHash(served, id),
      overrides,
    });

  it('reads, saves, lists, audits and restores a running plugin’s agent as a built-in one', async () => {
    const served = await serve({ overrides: { plugins: [demoPlugin()] } });

    const before = await callAs(served.owner, 'bureau.agents.overrides.get', { id: 'demo:echo' });
    expect(before.result).toMatchObject({ id: 'demo:echo', version: null });
    const first = await saveFor(served, 'demo:echo', { instructions: 'You echo in capitals.' });
    expect(first.result).toMatchObject({ id: 'demo:echo', version: 1 });
    const second = await saveFor(served, 'demo:echo', { instructions: 'You echo quietly.' });
    expect(second.result).toMatchObject({ version: 2 });

    const versions = listOf(
      await callAs(served.owner, 'bureau.agents.versions.list', { id: 'demo:echo' }),
      'versions',
    );
    expect(versions.map((entry) => entry['revision'])).toEqual([2, 1]);
    expect(versions[1]).toMatchObject({ overrides: { instructions: 'You echo in capitals.' } });
    const restored = await callAs(served.owner, 'bureau.agents.versions.restore', {
      id: 'demo:echo',
      revision: 1,
      expectedHash: (second.result as { hash: string }).hash,
    });
    expect(restored.result).toMatchObject({ id: 'demo:echo', revision: 3 });
    const detail = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'demo:echo',
    });
    expect(detail.result).toMatchObject({
      codeDefinition: { instructions: 'You echo in capitals.' },
    });
    // The audit entries are filed under the agent, whose identifier holds a `:`.
    const page = await served.bureau.audit.query({
      runId: 'agent:demo:echo',
      type: 'agent.updated',
    });
    expect(page.records.map((record) => record.detail?.['revision'])).toEqual([1, 2, 3]);
    expect(page.records[0]?.detail).toMatchObject({ agentName: 'demo:echo', revision: 1 });
  });

  it('answers each agent that takes no override with its reason, and writes no version', async () => {
    const disabled = await serve({
      overrides: { plugins: [demoPlugin()], pluginConfiguration: { demo: { enabled: false } } },
    });
    const unavailable = await callAs(disabled.owner, 'bureau.agents.overrides.update', {
      id: 'demo:echo',
      expectedHash: 'x',
      overrides: { limits: { steps: 5 } },
    });
    expect(unavailable.error?.data).toMatchObject({ reason: 'agent-unavailable' });
    expect(unavailable.error?.data?.httpStatus).toBe(422);
    const read = await callAs(disabled.owner, 'bureau.agents.overrides.get', { id: 'demo:echo' });
    expect(read.error?.data?.httpStatus).toBe(404);
    const listed = await callAs(disabled.owner, 'bureau.agents.versions.list', {
      id: 'demo:echo',
    });
    expect(listOf(listed, 'versions')).toEqual([]);

    const served = await serve({ overrides: { plugins: [demoPlugin()] } });
    const scripted = await callAs(served.owner, 'bureau.agents.overrides.update', {
      id: 'demo:scripted',
      expectedHash: 'x',
      overrides: { limits: { steps: 5 } },
    });
    expect(scripted.error?.data).toMatchObject({ reason: 'agent-not-overridable' });
    expect(scripted.error?.data?.httpStatus).toBe(422);
    const none = await callAs(served.owner, 'bureau.agents.versions.list', {
      id: 'demo:scripted',
    });
    expect(listOf(none, 'versions')).toEqual([]);
  });
});
