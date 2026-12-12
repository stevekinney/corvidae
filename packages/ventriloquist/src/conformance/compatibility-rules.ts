import {
  CHECKPOINT_DESCRIPTOR_VERSION,
  parseCheckpointDescriptor,
} from '../session/checkpoint-descriptor.ts';
import { parseSessionRecord, type SessionRecord } from '../session/session-record.ts';
import {
  CHECKPOINT_DESCRIPTOR_FIXTURE,
  FULL_RECORD_FIXTURE,
  PRE_USAGE_RECORD_FIXTURE,
} from './compatibility-fixtures.ts';
import { isOk, sameValue } from './harness.ts';
import { holds, type ConformanceRule } from './rules.ts';
import type { CompatibilitySubject, ListableSessionRecordStore } from './subjects.ts';

const RECORD_FIXTURES: readonly SessionRecord[] = [PRE_USAGE_RECORD_FIXTURE, FULL_RECORD_FIXTURE];

/** Write `record` through the store's own methods, in the order a session writes it. */
async function writeThrough(
  store: ListableSessionRecordStore,
  record: SessionRecord,
): Promise<void> {
  holds(await isOk(store.begin(record.key, record.started)));
  if (record.closed !== undefined) holds(await isOk(store.finish(record.key, record.closed)));
  for (const attestation of record.attested ?? []) {
    holds(await isOk(store.attest(record.key, attestation)));
  }
}

/** The rules that keep a persisted record and a checkpoint descriptor readable across versions: PER-3, PER-10. */
export function compatibilityRules(subject: CompatibilitySubject): readonly ConformanceRule[] {
  const createStore = subject.createStore.bind(subject);
  return [
    {
      id: 'CMP-1',
      seam: 'compatibility',
      statement: 'each frozen fixture parses with the shipped parsers and parses to itself',
      clauses: ['PER-3', 'PER-10'],
      run: () => {
        for (const record of RECORD_FIXTURES) {
          holds(sameValue(parseSessionRecord(record), record));
        }
        holds(
          sameValue(
            parseCheckpointDescriptor(CHECKPOINT_DESCRIPTOR_FIXTURE),
            CHECKPOINT_DESCRIPTOR_FIXTURE,
          ),
        );
        holds(CHECKPOINT_DESCRIPTOR_FIXTURE.version === CHECKPOINT_DESCRIPTOR_VERSION);
      },
    },
    {
      id: 'CMP-2',
      seam: 'compatibility',
      statement: 'each record fixture round-trips through the host store unchanged',
      clauses: ['PER-3', 'PER-8'],
      run: async () => {
        for (const record of RECORD_FIXTURES) {
          const store = await createStore({ retainPerSubject: 16 });
          await writeThrough(store, record);
          const read = await store.list(record.key.workspaceId, record.key.subject);
          holds(read.length === 1 && sameValue(read[0], record));
        }
      },
    },
    {
      id: 'CMP-3',
      seam: 'compatibility',
      statement: 'the checkpoint descriptor round-trips through JSON and its parser',
      clauses: ['PER-10'],
      run: () => {
        const parsed = parseCheckpointDescriptor(
          JSON.parse(JSON.stringify(CHECKPOINT_DESCRIPTOR_FIXTURE)),
        );
        holds(sameValue(parsed, CHECKPOINT_DESCRIPTOR_FIXTURE));
        // Written again, it is the same text: a second round trip changes nothing.
        const again = parseCheckpointDescriptor(JSON.parse(JSON.stringify(parsed)));
        holds(JSON.stringify(again) === JSON.stringify(parsed));
      },
    },
  ];
}
