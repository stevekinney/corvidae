import { describe, expect, it } from 'bun:test';

import {
  exampleAdmissionRequest,
  exampleConnection,
} from '@lostgradient/model-connections/testing';

import { createClaudeConnectionBinding } from './claude-connection-binding';
import { createClaudeHost, createDirectories, runTurn } from './claude-host.test-support';
import { createClaudeRunner } from './claude-runner';
import { createFakeClaude } from './fake-claude.test-support';

const admission = {
  admit: async () => {
    throw new Error('unused');
  },
  dispatch: async () => {
    throw new Error('unused');
  },
};

const connection = exampleConnection({ purpose: 'agent-harness', runtime: 'local' });

function make(overrides: Record<string, unknown>): () => unknown {
  return () =>
    createClaudeConnectionBinding({
      admission,
      connection,
      request: exampleAdmissionRequest(connection),
      account: 'account-label',
      readEpoch: async () => 1,
      ...overrides,
    });
}

function refusing(shape: Parameters<typeof exampleConnection>[0]): () => unknown {
  const other = exampleConnection({ purpose: 'agent-harness', runtime: 'local', ...shape });
  return make({ connection: other, request: exampleAdmissionRequest(other) });
}

describe('createClaudeConnectionBinding', () => {
  it('accepts an API key on a runtime the host owns', () => {
    expect(make({})).not.toThrow();
    expect(refusing({ runtime: 'customer-managed' })).not.toThrow();
  });

  const cases: readonly (readonly [string, () => unknown, string])[] = [
    ['a plan mode', refusing({ auth: 'plan', billing: 'plan' }), 'api-key'],
    ['a workload identity', refusing({ auth: 'workload-identity' }), 'mode'],
    ['no mode', refusing({ auth: 'none', billing: 'none', reference: undefined }), 'mode'],
    ['platform billing', refusing({ runtime: 'customer-managed', billing: 'platform' }), 'billing'],
    ['model inference', refusing({ purpose: 'model-inference' }), 'agent-harness'],
    ['a hosted runtime', refusing({ runtime: 'hosted' }), 'hosted'],
    [
      'a saas environment',
      make({ request: exampleAdmissionRequest(connection, { environment: 'saas' }) }),
      'environment',
    ],
    [
      'a claim contradicting the descriptor',
      make({ request: exampleAdmissionRequest(connection, { mode: 'plan' }) }),
      'contradicts',
    ],
    ['a malformed descriptor', make({ connection: { ...connection, revision: -1 } }), 'malformed'],
    [
      'a malformed claim',
      make({ request: { ...exampleAdmissionRequest(connection), principal: '' } }),
      'principal',
    ],
    ['an empty account', make({ account: '' }), 'account'],
    ['no epoch reader', make({ readEpoch: undefined }), 'readEpoch'],
    ['no admission', make({ admission: undefined }), 'admission'],
  ];
  for (const [name, attempt, field] of cases) {
    it(`refuses ${name} with a TypeError naming the field`, () => {
      expect(attempt).toThrow(TypeError);
      expect(attempt).toThrow(field);
    });
  }

  it('checks the host records again each time', async () => {
    const host = createClaudeHost();
    const binding = host.binding();
    expect(await binding.check()).toEqual({ ok: true });
    host.advanceEpoch();
    expect(await binding.check()).toEqual({ ok: false, reason: 'epoch-changed' });
  });

  it('refuses every check when the epoch could not be read at creation', async () => {
    let reads = 0;
    const host = createClaudeHost();
    const binding = createClaudeConnectionBinding({
      admission,
      connection: host.connection(),
      request: exampleAdmissionRequest(host.connection()),
      account: 'account-label',
      readEpoch: async () => {
        reads += 1;
        if (reads === 1) throw new Error('unreadable');
        return 1;
      },
    });
    expect(await binding.check()).toEqual({ ok: false, reason: 'authority-unavailable' });
    const claude = createFakeClaude();
    const directories = createDirectories();
    const runner = createClaudeRunner({
      binding,
      query: claude.query,
      model: 'claude-test',
      ...directories,
      tools: ['Read'],
    });
    expect(await runTurn(runner).ended).toMatchObject({ reason: 'authority-unavailable' });
    expect(claude.sessions).toHaveLength(0);
  });
});
