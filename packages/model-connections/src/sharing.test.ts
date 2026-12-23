import { describe, expect, test } from 'bun:test';

import {
  activeGrant,
  claimConnection,
  decideConnection,
  EMPTY_CONNECTION_SHARING,
  endConnection,
  parseConnectionSharing,
  putGrant,
  removeGrant,
  type ConnectionOperation,
  type ConnectionSharing,
  type GrantRequest,
} from './sharing.ts';

const WORKSPACE = 'workspace-1';
const CONNECTION = 'connection-a';

/** The stored form, pinned: a change to it is a new version. */
const GOLDEN =
  '{"version":1,"sequence":2,"owners":[{"connectionId":"connection-a","owner":"alice","ended":false}],"grants":[{"connectionId":"connection-a","workspace":"workspace-1","owner":"alice","grantee":"bob","permissions":["view"],"expiresAt":null,"revision":1},{"connectionId":"connection-a","workspace":"workspace-1","owner":"alice","grantee":"carol","permissions":["use","view"],"expiresAt":1800000000000,"revision":2}]}';

const request = (grantee: string, over: Partial<GrantRequest> = {}): GrantRequest => ({
  connectionId: CONNECTION,
  workspace: WORKSPACE,
  owner: 'alice',
  grantee,
  permissions: ['view'],
  expiresAt: null,
  expectedRevision: null,
  ...over,
});

/** Writes a grant as an owner who has just read the record. */
function put(sharing: ConnectionSharing, wanted: GrantRequest): ConnectionSharing {
  const result = putGrant(sharing, {
    ...wanted,
    expectedRevision: wanted.expectedRevision ?? sharing.sequence,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.sharing;
}

const two = () =>
  put(
    put(EMPTY_CONNECTION_SHARING, request('bob')),
    request('carol', { permissions: ['view', 'use'], expiresAt: 1_800_000_000_000 }),
  );

describe('the stored record', () => {
  test('is pinned by golden vectors and reads back what it wrote', () => {
    expect(JSON.stringify(two())).toBe(GOLDEN);
    const parsed = parseConnectionSharing(JSON.parse(GOLDEN), WORKSPACE);
    expect(parsed).toEqual({ ok: true, sharing: two() });
    expect(JSON.stringify(EMPTY_CONNECTION_SHARING)).toBe(
      '{"version":1,"sequence":0,"owners":[],"grants":[]}',
    );
  });

  test('refuses a newer version apart from anything malformed', () => {
    expect(parseConnectionSharing({ version: 2, anything: true }, WORKSPACE)).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
  });

  const stored = () => JSON.parse(GOLDEN) as Record<string, any>;
  const edited = (change: (record: Record<string, any>) => void) => {
    const record = stored();
    change(record);
    return record;
  };
  const damaged: readonly (readonly [string, unknown])[] = [
    ['not an object', 'record'],
    ['nothing', null],
    ['no version', edited((r) => delete r['version'])],
    ['a version of zero', edited((r) => (r['version'] = 0))],
    ['a text version', edited((r) => (r['version'] = '1'))],
    ['an extra property', edited((r) => (r['email'] = 'a@example.test'))],
    ['an inherited field', Object.create(stored())],
    ['a negative sequence', edited((r) => (r['sequence'] = -1))],
    ['owners that are no list', edited((r) => (r['owners'] = {}))],
    ['an extra owner property', edited((r) => (r['owners'][0]['token'] = 'x'))],
    ['an empty owner', edited((r) => (r['owners'][0]['owner'] = ''))],
    ['an ended flag that is text', edited((r) => (r['owners'][0]['ended'] = 'no'))],
    ['a repeated owner', edited((r) => r['owners'].push(r['owners'][0]))],
    ['a repeated grant', edited((r) => r['grants'].push(r['grants'][1]))],
    ['grants out of order', edited((r) => (r['grants'] = r['grants'].toReversed()))],
    ['a grant of another workspace', edited((r) => (r['grants'][0]['workspace'] = 'workspace-2'))],
    ['a grant to its owner', edited((r) => (r['grants'][0]['grantee'] = 'alice'))],
    ['an extra grant property', edited((r) => (r['grants'][0]['reference'] = 'key'))],
    ['a missing expiry', edited((r) => delete r['grants'][0]['expiresAt'])],
    ['a text expiry', edited((r) => (r['grants'][0]['expiresAt'] = '2030-01-01'))],
    ['no permission', edited((r) => (r['grants'][0]['permissions'] = []))],
    ['an unknown permission', edited((r) => (r['grants'][0]['permissions'] = ['manage']))],
    ['permissions out of order', edited((r) => (r['grants'][1]['permissions'] = ['view', 'use']))],
    ['a revision of zero', edited((r) => (r['grants'][0]['revision'] = 0))],
    ['a revision past the sequence', edited((r) => (r['grants'][0]['revision'] = 3))],
  ];
  test.each(damaged)('refuses %s', (_name, value) => {
    expect(parseConnectionSharing(value, WORKSPACE)).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('grants', () => {
  test('a repeated request changes nothing, and a stale replacement is refused', () => {
    const made = two();
    const again = putGrant(made, request('bob'));
    expect(again).toMatchObject({ ok: true, changed: false });
    expect(putGrant(made, request('bob', { permissions: ['use'] }))).toEqual({
      ok: false,
      reason: 'conflict',
    });
    const revoked = removeGrant(made, CONNECTION, 'bob');
    expect(
      putGrant(revoked, request('bob', { permissions: ['use'], expectedRevision: 1 })),
    ).toEqual({ ok: false, reason: 'conflict' });
    // Nor does the creation asked again, whether it named the empty record or nothing.
    for (const expectedRevision of [null, 0]) {
      expect(putGrant(revoked, request('bob', { expectedRevision }))).toEqual({
        ok: false,
        reason: 'conflict',
      });
    }
    // A grant made after the revocation does not repeat its revision.
    expect(put(revoked, request('bob')).grants[0]?.revision).toBe(4);
    expect(removeGrant(revoked, CONNECTION, 'bob')).toBe(revoked);
  });

  test('applies to its connection, workspace, owner and grantee until the millisecond it expires', () => {
    const facts = {
      connectionId: CONNECTION,
      workspace: WORKSPACE,
      owner: 'alice',
      grantee: 'carol',
      now: 1_799_999_999_999,
    };
    expect(activeGrant(two(), facts)?.revision).toBe(2);
    expect(activeGrant(two(), { ...facts, now: 1_800_000_000_000 })).toBeUndefined();
    expect(activeGrant(two(), { ...facts, connectionId: 'connection-b' })).toBeUndefined();
    expect(activeGrant(two(), { ...facts, workspace: 'workspace-2' })).toBeUndefined();
    expect(activeGrant(two(), { ...facts, owner: 'dave' })).toBeUndefined();
    expect(activeGrant(two(), { ...facts, grantee: 'dave' })).toBeUndefined();
  });

  test('a disconnect ends them and takes none until a new sign-in, which revives none', () => {
    const ended = endConnection(two(), CONNECTION, 'alice');
    expect(ended.grants).toEqual([]);
    expect(putGrant(ended, request('bob'))).toEqual({ ok: false, reason: 'ended' });
    const claimed = claimConnection(ended, CONNECTION, 'alice');
    expect(claimed.grants).toEqual([]);
    // A replacement named before the disconnect gives nothing back either.
    expect(putGrant(claimed, request('bob', { expectedRevision: two().sequence }))).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(putGrant(claimed, request('bob', { expectedRevision: claimed.sequence }))).toMatchObject(
      { ok: true },
    );
    // Ending a connection nobody recorded still leaves the mark.
    expect(endConnection(EMPTY_CONNECTION_SHARING, CONNECTION, 'alice').owners).toEqual([
      { connectionId: CONNECTION, owner: 'alice', ended: true },
    ]);
  });

  test('signing in again keeps them for the same owner only', () => {
    expect(claimConnection(two(), CONNECTION, 'alice').grants).toHaveLength(2);
    expect(claimConnection(two(), CONNECTION, 'dave').grants).toEqual([]);
    // A record that names no owner for the connection keeps none either.
    const unowned = { ...two(), owners: [] };
    expect(claimConnection(unowned, CONNECTION, 'alice').grants).toEqual([]);
  });

  test('only the recorded owner adds one', () => {
    expect(putGrant(two(), request('bob', { owner: 'dave' }))).toEqual({
      ok: false,
      reason: 'ended',
    });
  });

  test('a full record takes no more', () => {
    let sharing: ConnectionSharing = EMPTY_CONNECTION_SHARING;
    for (let index = 0; index < 256; index += 1) sharing = put(sharing, request(`member-${index}`));
    const oneMore = request('one-more', { expectedRevision: sharing.sequence });
    expect(putGrant(sharing, oneMore)).toEqual({ ok: false, reason: 'limit' });
    expect(parseConnectionSharing(sharing, WORKSPACE).ok).toBe(true);
  });
});

describe('the judgement', () => {
  const owner = { owner: 'alice', administrator: false };
  const grantee = { owner: 'bob', administrator: false };
  const member = { owner: 'carol', administrator: false };
  const administrator = { owner: 'admin', administrator: true };
  const personal = { ownership: 'personal', owner: 'alice' } as const;
  const unowned = { ownership: 'personal', owner: undefined } as const;
  const shared = { ownership: 'shared' } as const;
  const operations: readonly ConnectionOperation[] = [
    'list',
    'detail',
    'authorize',
    'disconnect',
    'use',
    'grant.create',
    'grant.list',
    'grant.revoke',
  ];
  const row = (
    actor: Parameters<typeof decideConnection>[1],
    connection: Parameters<typeof decideConnection>[2],
    grant?: Parameters<typeof decideConnection>[3],
  ) => operations.map((operation) => decideConnection(operation, actor, connection, grant)[0]);

  // a = allowed, f = forbidden, u = unknown, n = not-shareable, in the order of `operations`.
  test('is this matrix', () => {
    expect(row(owner, personal).join('')).toBe('aaaaaaaa');
    expect(row(grantee, personal, { permissions: ['view'] }).join('')).toBe('aaffffff');
    expect(row(grantee, personal, { permissions: ['use'] }).join('')).toBe('aaffafff');
    expect(row(member, personal).join('')).toBe('uuuuuuuu');
    expect(row(administrator, personal).join('')).toBe('uuuuuuuu');
    expect(row(administrator, unowned).join('')).toBe('aaaaffff');
    expect(row(member, unowned).join('')).toBe('uuuuuuuu');
    expect(row(member, shared).join('')).toBe('aaffafff');
    expect(row(administrator, shared).join('')).toBe('aaaaannn');
  });
});
