import { describe, expect, test } from 'bun:test';

import { isFixtureCheck, type FixtureCheck } from '../../../scripts/chef/design-rows-resolved.ts';
import {
  distinctFixtureChecks,
  failedFixtureChecks,
  fixtureMismatch,
  fixtureOrigin,
  fixturePath,
  observedFixtureState,
} from './design-review-fixtures.ts';
import { parseCaptureManifest } from './design-review-rows.ts';

const agent: FixtureCheck = {
  check: 'agent-definition-source',
  world: 'e2e-host',
  subject: 'writer',
  expected: 'file',
};
const provider: FixtureCheck = {
  check: 'connected-provider',
  world: 'sample-world',
  subject: 'anthropic',
  expected: 'disconnected',
};

describe('isFixtureCheck', () => {
  test('accepts the two declared checks and refuses everything else', () => {
    expect(isFixtureCheck(agent)).toBe(true);
    expect(isFixtureCheck(provider)).toBe(true);
    for (const bad of [
      undefined,
      'agent',
      { ...agent, expected: 'connected' },
      { ...provider, expected: 'code' },
      { ...agent, world: 'stress' },
      { ...agent, subject: '../etc' },
      { ...agent, check: 'anything' },
    ]) {
      expect(isFixtureCheck(bad)).toBe(false);
    }
  });
});

describe('observedFixtureState', () => {
  test('reads an agent source from the agents the host lists', () => {
    const body = {
      agents: [
        { agent: 'writer', kind: 'code' },
        { agent: 'other', kind: 'file' },
      ],
    };
    expect(observedFixtureState(agent, body)).toBe('code');
    expect(observedFixtureState({ ...agent, subject: 'missing' }, body)).toBe('absent');
    expect(observedFixtureState(agent, { agents: [{ agent: 'writer', kind: 'odd' }] })).toBe(
      'unreadable',
    );
    expect(observedFixtureState(agent, { providers: [] })).toBe('unreadable');
  });

  test('reads a provider connection and never copies another field', () => {
    const body = {
      providers: [{ name: 'anthropic', connected: true, hasKey: true, apiKey: 'sk-secret' }],
    };
    expect(observedFixtureState(provider, body)).toBe('connected');
    expect(observedFixtureState(provider, { providers: [{ name: 'anthropic' }] })).toBe(
      'disconnected',
    );
    expect(observedFixtureState({ ...provider, subject: 'openai' }, body)).toBe('absent');
  });
});

describe('fixtureMismatch', () => {
  test('names the check, subject, host and both states, or nothing when they agree', () => {
    expect(fixtureMismatch(agent, 'file')).toBeUndefined();
    expect(fixtureMismatch(provider, 'connected')).toBe(
      'connected-provider for "anthropic" on the sample-world host expected disconnected but observed connected',
    );
  });
});

describe('the host a check reads', () => {
  test('maps each world to its port in the block and each check to its path', () => {
    expect(fixtureOrigin('e2e-host', 7000)).toBe('http://127.0.0.1:7000');
    expect(fixtureOrigin('sample-world', 7000)).toBe('http://127.0.0.1:7006');
    expect(fixturePath(agent)).toBe('/api/agents');
    expect(fixturePath(provider)).toBe('/host/providers');
  });

  test('a check two witnesses declare is read once', () => {
    expect(distinctFixtureChecks([{ fixture: agent }, {}, { fixture: { ...agent } }])).toEqual([
      agent,
    ]);
  });

  test('reports each failing check by name and treats an unreadable host as a failure', async () => {
    const reads: string[] = [];
    const failures = await failedFixtureChecks([agent, provider], async (world, path) => {
      reads.push(`${world} ${path}`);
      if (path === '/host/providers') throw new Error('refused');
      return { agents: [{ agent: 'writer', kind: 'file' }] };
    });
    expect(reads).toEqual(['e2e-host /api/agents', 'sample-world /host/providers']);
    expect(failures).toEqual([
      'connected-provider for "anthropic" on the sample-world host expected disconnected but observed unreachable',
    ]);
  });
});

describe('a manifest that declares a fixture', () => {
  const witness = {
    row: '1',
    route: '/',
    state: 's',
    kind: 'first-run',
    specification: 'applications/interborough/tests/e2e/first-run.spec.ts',
    title: 'a title',
    world: 'e2e-host',
    name: 'phone',
    width: 375,
    theme: 'light',
    targets: ['role:heading:Welcome'],
    visible: 'v',
    scrolling: 'none',
  };
  const manifest = (extra: Record<string, unknown>) =>
    JSON.stringify({
      version: 2,
      issue: 'COR-9',
      captures: [
        { row: '1', route: '/', state: 's', kind: 'first-run', theme: 'light', width: 375 },
      ],
      witnesses: [{ ...witness, ...extra }],
    });

  test('keeps a well-formed fixture and refuses a malformed one', () => {
    expect(typeof parseCaptureManifest(manifest({ fixture: agent }))).toBe('object');
    expect(typeof parseCaptureManifest(manifest({}))).toBe('object');
    expect(parseCaptureManifest(manifest({ fixture: { ...agent, expected: 'maybe' } }))).toBe(
      "the capture manifest's witness 1 is malformed",
    );
  });
});
