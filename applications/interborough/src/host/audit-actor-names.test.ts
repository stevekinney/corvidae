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
});
