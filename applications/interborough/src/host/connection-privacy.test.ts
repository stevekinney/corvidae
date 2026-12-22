/**
 * COR-3235: the signed-in plan is hidden from everyone who may not use it. What a member without
 * access can read is taken before anyone signed in and again after the holder did, and the two are
 * compared whole, so a surface that says anything about the account fails here.
 */
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

/** Every read of the catalog a member or an administrator has. */
async function readings(
  workspace: Awaited<ReturnType<typeof sharedWorkspace>>,
  actor: string,
): Promise<Record<string, unknown>> {
  const seen: Record<string, unknown> = {};
  const rpc = async (name: string, method: string, params: object = {}) => {
    const answered = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    seen[name] = JSON.parse(answered.text);
  };
  await rpc('catalog', 'bureau.agents.catalog');
  await rpc('models', 'bureau.agents.models', { agentName: 'planner' });
  await rpc('models of a whole catalog', 'bureau.agents.models', { agentName: 'open' });
  await rpc('definition', 'bureau.agents.definitions.get', { id: 'open' });
  await rpc('definitions', 'bureau.agents.definitions.list');
  await rpc('decision models', 'bureau.decisions.models');
  await rpc('diagnostics', 'bureau.diagnostics.get');
  await rpc('attention', 'bureau.health.attention');
  await rpc('connections', 'interborough.connections.list');
  await rpc('audit', 'bureau.audit.query', {});
  // Less the records of the writes below, which each earlier reading left behind.
  const trail = seen['audit'] as { result: { records: { resource?: string }[] } };
  trail.result.records = trail.result.records.filter((entry) => entry.resource !== 'agent:listed');
  await rpc('events', 'bureau.events', {});
  // A write that names a plan model is judged as one that names a model nothing has.
  await rpc('create', 'bureau.agents.definitions.create', {
    id: 'probe',
    definition: { name: 'Probe', model: 'chatgpt/gpt-5', instructions: 'Answer.' },
  });
  await rpc('delete', 'bureau.agents.definitions.delete', { id: 'probe' });
  // A list entry is left out, not refused: what the saved agent then offers must not differ.
  await rpc('listing', 'bureau.agents.definitions.create', {
    id: 'listed',
    definition: {
      name: 'Listed',
      model: 'anthropic/sonnet',
      models: ['anthropic/sonnet', 'chatgpt/gpt-5'],
      instructions: 'Answer.',
    },
  });
  await rpc('listed models', 'bureau.agents.models', { agentName: 'listed' });
  const written = seen['listing'] as { result?: { hash?: string } };
  if (written.result !== undefined)
    await rpc('unlist', 'bureau.agents.definitions.delete', {
      id: 'listed',
      expectedHash: written.result.hash,
    });
  for (const [method, path] of [
    ['GET', '/host/providers'],
    ['GET', '/host/status'],
    ['GET', '/host/chatgpt'],
    ['GET', '/host/chatgpt/sign-in?attempt=none'],
    ['DELETE', '/host/chatgpt/sign-in?attempt=none'],
    // Signing out of a plan the caller does not hold changes nothing, so it is a read here.
    ['DELETE', '/host/chatgpt'],
  ] as const) {
    const answered = await workspace.call(actor, method, path);
    seen[`${method} ${path}`] = [answered.status, answered.text];
  }
  return seen;
}

/** The plan's connection, as its holder lists it. */
async function planOf(
  workspace: Awaited<ReturnType<typeof sharedWorkspace>>,
  actor: string,
): Promise<string> {
  const answered = await workspace.operation(actor, 'list');
  const listed = answered.result as { connections: { id: string; kind: string }[] };
  return listed.connections.find((connection) => connection.kind === 'plan')!.id;
}

describe('a caller without access to the plan', () => {
  test('is not told of a sign-in under way, or that the first model provider arrived', async () => {
    const workspace = await sharedWorkspace();
    const attention = async () => {
      const read = await readings(workspace, 'other-admin');
      return read['attention'];
    };
    const status = async (actor: string) => {
      const answered = await workspace.call(actor, 'GET', '/host/chatgpt');
      return answered.text;
    };
    const before = { attention: await attention(), status: await status('other-admin') };
    expect(JSON.stringify(before.attention)).toContain('no-provider');

    const started = await workspace.call('admin', 'POST', '/host/chatgpt/sign-in');
    expect(started.status).toBe(200);
    expect(await status('admin')).toContain('"pending":true');
    expect(await status('other-admin')).toBe(before.status);

    await workspace.signIn('admin');
    expect({ attention: await attention(), status: await status('other-admin') }).toEqual(before);
  });

  test('reads the same before and after someone signs it in', async () => {
    const workspace = await sharedWorkspace();
    // A shared key, so that an agent with no list of models has a whole catalog to show.
    const answered = await workspace.call('admin', 'GET', '/host/providers');
    const snapshot = JSON.parse(answered.text) as { configurationRevision: string | null };
    const connected = await workspace.call('admin', 'PUT', '/host/providers/anthropic', {
      apiKey: 'sk-test-connection-privacy',
      operationId: 'connect-privacy',
      expectedRevision: snapshot.configurationRevision,
    });
    expect(connected.status, connected.text).toBe(200);
    const before = {
      administrator: await readings(workspace, 'other-admin'),
      member: await readings(workspace, 'bob'),
    };
    await workspace.signIn('admin');
    const sent = workspace.requests.length;
    expect({
      administrator: await readings(workspace, 'other-admin'),
      member: await readings(workspace, 'bob'),
    }).toEqual(before);
    // Which of an administrator's reads are refused outright: two equal refusals compare nothing.
    const refused = Object.entries(before.administrator)
      .filter(([, value]) =>
        Array.isArray(value) ? value[0] !== 200 : 'error' in (value as object),
      )
      .map(([key]) => key);
    expect(refused).toEqual(['diagnostics', 'events', 'create', 'delete', 'GET /host/status']);
    // Nothing they read asked the plan for anything.
    expect(workspace.requests.length).toBe(sent);

    // The same after the holder disconnects.
    const planId = await planOf(workspace, 'admin');
    const disconnected = await workspace.operation('admin', 'disconnect', { connectionId: planId });
    expect(disconnected.fault).toBeUndefined();
    expect({
      administrator: await readings(workspace, 'other-admin'),
      member: await readings(workspace, 'bob'),
    }).toEqual(before);
    await workspace.signIn('admin');

    // An agent that names a plan model still opens for others, its model unavailable.
    const rpc = async (actor: string, method: string, params: object) => {
      const reply = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      });
      return JSON.parse(reply.text) as { result?: Record<string, unknown>; error?: unknown };
    };
    // The holder does read it, so the comparison above compared something that changed.
    expect(JSON.stringify(await rpc('admin', 'bureau.agents.catalog', {}))).toContain('gpt-5');
    const written = await rpc('admin', 'bureau.agents.definitions.create', {
      id: 'planned',
      definition: { name: 'Planned', model: 'chatgpt/gpt-5', instructions: 'Answer.' },
    });
    expect(written.error).toBeUndefined();
    const unavailable = {
      provider: 'chatgpt',
      model: 'gpt-5',
      displayName: 'gpt-5',
      unavailable: true,
    };
    const offered = await rpc('other-admin', 'bureau.agents.models', { agentName: 'planned' });
    expect(offered.result?.['default']).toEqual({ provider: 'chatgpt', model: 'gpt-5' });
    expect(offered.result?.['models']).toContainEqual(unavailable);
    const opened = await rpc('other-admin', 'bureau.agents.definitions.get', { id: 'planned' });
    expect(opened.result?.['state']).toBe('ready');
    // The holder's own answer does not mark it.
    const own = await rpc('admin', 'bureau.agents.models', { agentName: 'planned' });
    expect(own.result?.['models']).not.toContainEqual(unavailable);

    // The holder leaves with the account still signed in. An administrator is listed the plan, to
    // remove it, and nothing of whose it was.
    workspace.directory.delete('admin');
    const listed = await workspace.operation('other-admin', 'list');
    expect(listed.text).toContain(planId);
    expect(listed.text).not.toContain('team:admin');
    const detail = await workspace.operation('other-admin', 'get', { connectionId: planId });
    expect(detail.text).not.toContain('team:admin');
    const status = await workspace.call('other-admin', 'GET', '/host/chatgpt');
    expect(status.text).toBe('{"available":true,"pending":false,"signedIn":false,"models":[]}');
    expect(JSON.stringify(await rpc('other-admin', 'bureau.agents.catalog', {}))).not.toContain(
      'gpt-5',
    );
  });
});
