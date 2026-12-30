/**
 * COR-3681: what the host's own writers store as a record's principal is the owner its directory
 * looks up, so a change one administrator made reads under their name to another.
 */
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

describe('who the audit log names on a host with members (COR-3681)', () => {
  test('two administrators each read the change of both', async () => {
    const workspace = await sharedWorkspace(
      {},
      { deploymentSecrets: { 'anthropic-api-key': 'not-a-real-key' } },
    );
    for (const [actor, displayName] of [
      ['admin', 'Ada Lovelace'],
      ['other-admin', 'Grace Hopper'],
    ] as const) {
      workspace.directory.set(actor, { ...workspace.directory.get(actor)!, displayName });
      const id = `made-by-${actor}`;
      const created = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
        jsonrpc: '2.0',
        id: 1,
        method: 'bureau.agents.definitions.create',
        params: {
          id,
          definition: { name: id, model: 'anthropic/sonnet', instructions: 'Answer.' },
        },
      });
      expect(JSON.parse(created.text).error).toBeUndefined();
    }

    const actorsAs = async (actor: string) => {
      const answered = await workspace.call(actor, 'POST', '/bureau/jsonrpc', {
        jsonrpc: '2.0',
        id: 1,
        method: 'bureau.audit.query',
        params: {},
      });
      const { result } = JSON.parse(answered.text) as {
        result: { records: { resource?: string; actedBy?: object }[] };
      };
      return Object.fromEntries(
        result.records
          .filter((record) => record.resource?.startsWith('agent:made-by-'))
          .map((record) => [record.resource, record.actedBy]),
      );
    };

    expect(await actorsAs('admin')).toEqual({
      'agent:made-by-admin': { kind: 'self' },
      'agent:made-by-other-admin': { kind: 'person', name: 'Grace Hopper' },
    });
    expect(await actorsAs('other-admin')).toEqual({
      'agent:made-by-admin': { kind: 'person', name: 'Ada Lovelace' },
      'agent:made-by-other-admin': { kind: 'self' },
    });
  });

  test('what an agent’s tools did to a workflow reads as that agent to both', async () => {
    /** The one tool call the next run makes. */
    let planned: { name: string; arguments: Record<string, unknown> } | undefined;
    const workspace = await sharedWorkspace(
      {
        'agents/scribe.md':
          '---\nname: scribe\nmodel: anthropic/sonnet\ntools: [bureau:workflows-create, bureau:workflows-pause]\napprovals: { bureau:workflows-create: never, bureau:workflows-pause: never }\n---\nWrite.\n',
      },
      {
        deploymentSecrets: { 'anthropic-api-key': 'not-a-real-key' },
        options: {
          resolveProviderGenerate: () => async () => {
            const call = planned;
            planned = undefined;
            return call === undefined
              ? { content: 'done', toolCalls: [] }
              : { content: '', toolCalls: [{ id: crypto.randomUUID(), ...call }] };
          },
        },
      },
    );
    const run = async (name: string, args: Record<string, unknown>) => {
      planned = { name, arguments: args };
      const handle = await workspace.host.bureau.tasks.start('scribe', 'go', {
        principal: 'team:other-admin',
      });
      await handle.result();
      return `agent-run:${handle.id}`;
    };

    const created = await run('bureau__workflows-create', {
      name: 'Digest',
      trigger: { kind: 'schedule', spec: '1h' },
      steps: [{ kind: 'activity', handler: 'agent', input: { agent: 'open', message: 'Write' } }],
    });
    const paused = await run('bureau__workflows-pause', {
      id: 'digest',
      expectedHash: workspace.host.bureau.workflows!.list()[0]!.hash,
    });

    for (const reader of ['admin', 'other-admin']) {
      const answered = await workspace.call(reader, 'POST', '/bureau/jsonrpc', {
        jsonrpc: '2.0',
        id: 1,
        method: 'bureau.audit.query',
        params: { runId: 'workflow:digest' },
      });
      const { result } = JSON.parse(answered.text) as {
        result: { records: { type: string; principal: string; actedBy?: object }[] };
      };
      expect(
        result.records.map(({ type, principal, actedBy }) => ({ type, principal, actedBy })),
      ).toEqual([
        {
          type: 'workflow.created',
          principal: created,
          actedBy: { kind: 'agent', name: 'scribe' },
        },
        { type: 'workflow.paused', principal: paused, actedBy: { kind: 'agent', name: 'scribe' } },
      ]);
    }
  });
});
