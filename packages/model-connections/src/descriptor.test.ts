import { describe, expect, it } from 'bun:test';
import { parseModelConnection, serializeModelConnection } from './index.ts';
import { exampleConnection } from './testing.ts';

const secretLikeValues = [
  'sk-live-0123456789abcdef',
  'Bearer abc.def.ghi',
  'bearer lowercase-token',
];

function issuesFor(input: unknown) {
  const result = parseModelConnection(input);
  if (result.ok) throw new Error('expected the descriptor to be rejected');
  return result.issues;
}

describe('model connection descriptor round trips', () => {
  const examples = {
    'api key': exampleConnection({
      auth: 'api-key',
      billing: 'api-key',
      reference: 'vault/openai',
    }),
    plan: exampleConnection({ auth: 'plan', billing: 'plan', reference: 'vault/plan-account' }),
    'workload identity': exampleConnection({
      runtime: 'hosted',
      auth: 'workload-identity',
      billing: 'api-key',
      reference: 'identity/gateway',
    }),
    'platform billing': exampleConnection({
      runtime: 'hosted',
      auth: 'workload-identity',
      billing: 'platform',
      reference: 'identity/platform',
    }),
    'credential-free local': exampleConnection({
      runtime: 'local',
      auth: 'none',
      billing: 'none',
      reference: undefined,
    }),
  };

  for (const [name, connection] of Object.entries(examples)) {
    it(`preserves ${name}`, () => {
      const wire = JSON.parse(JSON.stringify(serializeModelConnection(connection)));
      const parsed = parseModelConnection(wire);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value).toEqual(connection);
    });
  }
});

describe('model connection descriptor rejection', () => {
  it('rejects every contradictory combination', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      [
        'platform billing on a local runtime',
        { runtime: 'local', auth: 'workload-identity', billing: 'platform' },
      ],
      ['no auth with api-key billing', { auth: 'none', billing: 'api-key' }],
      ['no auth with platform billing', { runtime: 'hosted', auth: 'none', billing: 'platform' }],
      ['plan billing with api-key auth', { auth: 'api-key', billing: 'plan' }],
    ];
    for (const [name, overrides] of cases) {
      const issues = issuesFor({ ...exampleConnection(), ...overrides });
      expect(
        issues.some((issue) => issue.code === 'contradictory-combination'),
        name,
      ).toBe(true);
    }
  });

  it('rejects unknown and missing versions', () => {
    expect(issuesFor({ ...exampleConnection(), version: 2 })[0]?.code).toBe('unknown-version');
    expect(issuesFor({ ...exampleConnection(), version: '1' })[0]?.code).toBe('unknown-version');
    const { version: _version, ...withoutVersion } = exampleConnection();
    expect(issuesFor(withoutVersion)[0]?.code).toBe('unknown-version');
  });

  it('rejects malformed, truncated and unknown-field input', () => {
    for (const input of [null, undefined, 'text', 7, [], {}, { version: 1 }]) {
      expect(issuesFor(input).length).toBeGreaterThan(0);
    }
    const truncated = { ...exampleConnection() } as Record<string, unknown>;
    delete truncated['revision'];
    expect(issuesFor(truncated).some((issue) => issue.path === 'revision')).toBe(true);
    expect(
      issuesFor({ ...exampleConnection(), auth: 'password' }).some(
        (issue) => issue.path === 'auth',
      ),
    ).toBe(true);
    expect(
      issuesFor({ ...exampleConnection(), revision: 1.5 }).some(
        (issue) => issue.path === 'revision',
      ),
    ).toBe(true);
    expect(
      issuesFor({ ...exampleConnection(), extra: 'value' }).some(
        (issue) => issue.code === 'unknown-field',
      ),
    ).toBe(true);
  });

  it('rejects raw secrets in any field without echoing them', () => {
    for (const secret of secretLikeValues) {
      for (const field of ['reference', 'id', 'ownerId', 'workspace', 'audience']) {
        const input = { ...exampleConnection(), [field]: secret };
        const issues = issuesFor(input);
        expect(issues.some((issue) => issue.code === 'raw-secret' && issue.path === field)).toBe(
          true,
        );
        expect(JSON.stringify(issues)).not.toContain(secret);
      }
      const extra = issuesFor({ ...exampleConnection(), apiKey: secret });
      expect(JSON.stringify(extra)).not.toContain(secret);
      expect(
        extra.some((issue) => issue.code === 'raw-secret' || issue.code === 'unknown-field'),
      ).toBe(true);
    }
  });

  it('ignores an inherited reference and treats an inherited required field as missing', () => {
    const base = exampleConnection({ reference: undefined });
    const inheritedReference = Object.create({ reference: 'vault/inherited' }) as Record<
      string,
      unknown
    >;
    Object.assign(inheritedReference, base);
    const parsed = parseModelConnection(inheritedReference);
    expect(parsed.ok && Object.hasOwn(parsed.value, 'reference')).toBe(false);

    for (const field of ['id', 'workspace', 'owner', 'ownerId', 'audience', 'revision']) {
      const input = Object.create({ [field]: exampleConnection()[field as 'id'] }) as Record<
        string,
        unknown
      >;
      for (const [key, value] of Object.entries(exampleConnection())) {
        if (key !== field) input[key] = value;
      }
      expect(JSON.stringify(issuesFor(input))).toContain(`"missing-field","path":"${field}"`);
    }
  });

  it('keeps diagnostics free of every supplied value', () => {
    const issues = issuesFor({
      ...exampleConnection(),
      owner: 'sk-owner-0123456789',
      billing: 'Bearer zzz',
    });
    const text = JSON.stringify(issues);
    expect(text).not.toContain('sk-owner-0123456789');
    expect(text).not.toContain('Bearer zzz');
  });
});
