import type { SessionRecordStore } from '../session/session-record-store.ts';
import type { SessionRecord } from '../session/session-record.ts';
import { SessionRecordError, holdsQuarantine } from '../session/session-record.ts';
import { SessionSlot } from '../session/session-slot.ts';
import {
  attestationOf,
  closedOf,
  isKilledBy,
  isNoFinalRecord,
  isOk,
  keyOf,
  refusalOf,
  startedOf,
  stateOf,
} from './harness.ts';
import { failureOf, holds, type ConformanceRule } from './rules.ts';
import type { SessionRecordStoreSubject } from './subjects.ts';

const OTHER_SUBJECT = 'conformance-other-subject';
const OTHER_WORKSPACE = 'conformance-other-workspace';

/** A record that is only `started`: what a host that crashed leaves, and what PER-7 reads as a quarantine. */
function startedOnly(index: number): SessionRecord {
  return { version: 1, key: keyOf(index), started: startedOf() };
}

/** Whether `error` is the refusal every store method raises for malformed input. */
function isRecordError(error: unknown, code: SessionRecordError['code']): boolean {
  return error instanceof SessionRecordError && error.code === code;
}

/** Begin and finish `index` with a complete cleanup, as a session that ended cleanly leaves it. */
async function writeComplete(
  store: SessionRecordStore,
  index: number,
  subject?: string,
): Promise<void> {
  const key = keyOf(index, undefined, subject);
  holds(await isOk(store.begin(key, startedOf())));
  holds(await isOk(store.finish(key, closedOf())));
}

/** The rules of a `SessionRecordStore`: IDN-6, PER-3, PER-4, PER-6, PER-8 and CLN-7. */
export function sessionRecordStoreRules(
  subject: SessionRecordStoreSubject,
): readonly ConformanceRule[] {
  const create = subject.create.bind(subject);
  const fresh = async (retainPerSubject = 16): Promise<SessionRecordStore> =>
    await create({ retainPerSubject });
  return [
    {
      id: 'SRS-1',
      seam: 'store',
      statement: 'begin refuses an existing key and never overwrites it',
      clauses: ['IDN-6', 'PER-4'],
      run: async () => {
        const store = await fresh();
        const key = keyOf(1);
        await writeComplete(store, 1);
        holds(
          (await refusalOf(store.begin(key, startedOf({ profileId: 'another' })))) === 'exists',
        );
        // An overwrite would have reset the record to `started` alone.
        holds(isKilledBy(await store.readFate(key), 'host-stop'));
      },
    },
    {
      id: 'SRS-2',
      seam: 'store',
      statement:
        'finish is write-once: an identical repeat is accepted, a different one conflicts and the first stands',
      clauses: ['PER-3', 'PER-4'],
      run: async () => {
        const store = await fresh();
        const key = keyOf(1);
        holds(await isOk(store.begin(key, startedOf())));
        holds(await isOk(store.finish(key, closedOf({ cause: 'host-stop' }))));
        holds(await isOk(store.finish(key, closedOf({ cause: 'host-stop' }))));
        const different = await refusalOf(store.finish(key, closedOf({ cause: 'host-dispose' })));
        holds(different === 'conflict');
        holds(isKilledBy(await store.readFate(key), 'host-stop'));
        holds((await refusalOf(store.finish(keyOf(2), closedOf()))) === 'not-found');
      },
    },
    {
      id: 'SRS-3',
      seam: 'store',
      statement:
        'retention keeps the latest N records of a subject, exempts the newest and any quarantine-holding record, and reads an evicted key as not-found',
      clauses: ['PER-8', 'PER-7', 'OC-3'],
      run: async () => {
        // The latest N are kept and the one before them is evicted.
        const store = await fresh(2);
        for (const index of [1, 2, 3]) await writeComplete(store, index);
        holds((await stateOf(store.readFate(keyOf(1)))) === 'not-found');
        holds(isKilledBy(await store.readFate(keyOf(2)), 'host-stop'));
        holds(isKilledBy(await store.readFate(keyOf(3)), 'host-stop'));

        // A record that holds a quarantine and the newest record are never evicted, however many
        // records follow, and one subject's eviction never reaches another's.
        const retained = await fresh(1);
        await writeComplete(retained, 1, OTHER_SUBJECT);
        holds(await isOk(retained.begin(keyOf(10), startedOf())));
        for (const index of [11, 12, 13]) await writeComplete(retained, index);
        holds(isNoFinalRecord(await retained.readFate(keyOf(10))));
        holds(isKilledBy(await retained.readFate(keyOf(13)), 'host-stop'));
        holds(isKilledBy(await retained.readFate(keyOf(1, undefined, OTHER_SUBJECT)), 'host-stop'));
        holds((await stateOf(retained.readFate(keyOf(11)))) === 'not-found');
      },
    },
    {
      id: 'SRS-4',
      seam: 'store',
      statement:
        'readFate is scoped by workspace and subject, and a key under another reads not-found',
      clauses: ['PER-6', 'IDN-4'],
      run: async () => {
        const store = await fresh();
        const key = keyOf(1);
        await writeComplete(store, 1);
        holds(isKilledBy(await store.readFate(key), 'host-stop'));
        const elsewhere = { ...key, workspaceId: OTHER_WORKSPACE };
        holds((await stateOf(store.readFate(elsewhere))) === 'not-found');
        const another = { ...key, subject: OTHER_SUBJECT };
        holds((await stateOf(store.readFate(another))) === 'not-found');
        // The same session identity under another subject is another record, not an existing key.
        holds(await isOk(store.begin(another, startedOf())));
        holds(isKilledBy(await store.readFate(key), 'host-stop'));
      },
    },
    {
      id: 'SRS-5',
      seam: 'store',
      statement:
        'attest refuses a mismatched session or generation, and a matching attestation clears the quarantine',
      clauses: ['CLN-7', 'PER-7'],
      run: async () => {
        const store = await fresh();
        const key = keyOf(1);
        holds(await isOk(store.begin(key, startedOf())));
        const stranger = await refusalOf(
          store.attest(key, attestationOf(keyOf(2).sessionId, null)),
        );
        holds(stranger === 'mismatch');
        // A record with no `closed` phase holds no generation, so a numeric one cannot belong to it.
        const numbered = await refusalOf(store.attest(key, attestationOf(key.sessionId, 3)));
        holds(numbered === 'generation-mismatch');
        const missing = await refusalOf(
          store.attest(keyOf(9), attestationOf(keyOf(9).sessionId, null)),
        );
        holds(missing === 'not-found');

        const matching = attestationOf(key.sessionId, null);
        holds(await isOk(store.attest(key, matching)));
        holds(await isOk(store.attest(key, matching)));
        // An attestation never changes what was recorded.
        holds(isNoFinalRecord(await store.readFate(key)));

        // What the store accepted is what lifts a restored quarantine, and only a matching one does.
        const record = startedOnly(1);
        const restored = new SessionSlot();
        holds(restored.restore([record]).includes(key.sessionId));
        holds(holdsQuarantine(record));
        holds(!restored.clear(attestationOf(key.sessionId, 3)).cleared);
        holds(restored.clear(matching).cleared);
        holds(!holdsQuarantine({ ...record, attested: [matching] }));
      },
    },
    {
      id: 'SRS-6',
      seam: 'store',
      statement: 'malformed records are refused with a SessionRecordError and change nothing',
      clauses: ['PER-3', 'PER-8'],
      run: async () => {
        const store = await fresh();
        const key = keyOf(1);
        const badKey = { ...key, sessionId: 'not-a-session-identity' };
        holds(
          isRecordError(await failureOf(() => store.begin(badKey, startedOf())), 'invalid-key'),
        );
        holds(isRecordError(await failureOf(() => store.readFate(badKey)), 'invalid-key'));
        const extra = { ...startedOf(), ticket: 'not-a-field' } as never;
        holds(isRecordError(await failureOf(() => store.begin(key, extra)), 'invalid-record'));
        holds((await stateOf(store.readFate(key))) === 'not-found');

        holds(await isOk(store.begin(key, startedOf())));
        const contradiction = closedOf({ cleanup: 'incomplete', quarantined: false });
        holds(
          isRecordError(await failureOf(() => store.finish(key, contradiction)), 'invalid-record'),
        );
        holds(isNoFinalRecord(await store.readFate(key)));
        const empty = { ...attestationOf(key.sessionId, null), observedChecks: [] };
        holds(
          isRecordError(await failureOf(() => store.attest(key, empty)), 'invalid-attestation'),
        );
      },
    },
  ];
}
