/**
 * Verifies binary storage snapshots remain readable by the engine.
 *
 * Contract: These fixtures freeze observable behavior. Engine PRs must not
 * change any EXISTING record — key, value, or ordering — inside a fixture;
 * that is a regression. Two narrow exceptions:
 *
 * 1. A PR that adds a new, independent durable key namespace (e.g.
 *    WFT-9/WFT-10's `catalog-entry:`/`catalog-active:` prefixes) may
 *    regenerate fixtures to add records under that new namespace, PROVIDED
 *    the diff is purely additive — every existing key's value and every
 *    existing key's presence is byte-for-byte unchanged.
 * 2. A PR that adds a new field to an EXISTING `WorkflowState`- or
 *    `Checkpoint`-shaped record (e.g. WFT-17's `WorkflowState.revision`,
 *    sibling to `versionTuple`; WFT-21's `Checkpoint.workflowExecutionToken`,
 *    sibling to `createdAt`) may regenerate fixtures because every embedded
 *    record of that shape's serialized value changes — PROVIDED every
 *    other field on that record, every other key, and key/record ordering
 *    are byte-for-byte unchanged apart from the one new field's addition.
 *
 * Verify either exception with a line-by-line diff against the prior
 * fixture, not by inspection of the regeneration script's intent; any
 * change beyond what the exception describes is still a regression and must
 * be reverted or justified as a real semantic change instead.
 *
 * COR-1988 (`WorkflowTimelineEntry.stepIndex`) changed only the `:timeline:`
 * records of these snapshots, in place. They were not regenerated, because the
 * generator no longer writes some records the snapshots hold (the `wf-idx-`
 * visibility index) and writes some they lack (`wf-gen:`), and that drift is no
 * part of this exception. An entry persisted before the field existed reads
 * without one: `engine/validation.test.ts` covers that shape.
 *
 * COR-2009 (Weft stamps what it stores on the engine's clock) changed two
 * records of `sleep-and-resume.bin` in place, for the same reason: its
 * `workflow:checkpoint` event (`ev:wf-sleep-and-resume:0000000000`) now carries
 * the scenario clock's 100 rather than 0, the stamp its `wf:` record's
 * `updatedAt` already had, and the stream head (`ev:wf-sleep-and-resume:head`)
 * carries that event's new hash. Both values are the regenerated replay
 * fixture's; no key was added, removed or reordered, and no other value moved.
 * The record format is unchanged, so a stream persisted with the old stamp
 * still reads.
 *
 * COR-2529 (`WorkflowState.errorCode` and `failedStep`) added the `failed-run` scenario, whose
 * `.bin` and replay JSON were generated, since a record cannot hold a field no scenario ever
 * writes. The ten earlier snapshots were not regenerated, for the reason COR-1988 gives: each reads
 * as written, with the new fields absent. `engine/failed-run-record.test.ts` reads a record
 * captured from the engine as it was before the change.
 *
 * COR-2536 (`ForkLineage.workflowExecutionToken`, the source run's token when it was forked) added
 * one field to the `forkedFrom` of a fork's `wf:` record, and the replay JSON of
 * `fork-from-checkpoint` was regenerated for it: the diff is that record's bytes and that one field
 * in its decoded state, and nothing else. The snapshots, `fork-from-checkpoint.bin` included, were
 * not regenerated, for the reason COR-1988 gives: the snapshot holds a fork whose lineage has no
 * token, which is the shape `engine.compare` must keep reading, and it still reads.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { Engine } from '../../src/core/engine.ts';
import {
  registerScenarioHandlers,
  scenarioNames,
} from '../../src/testing/replay-scenarios.test-support.ts';
import {
  storageBackends,
  teardown,
  type StorageBackendDescriptor,
} from '../../src/testing/storage-backends.test-support.ts';
import type { TraceFixture } from '../../src/testing/trace-fixture-support.test-support.ts';

// Resolved from this file, so the test runs from the repository root as well as the package.
const checkpointFixtureDirectory = import.meta.dir;
const replayFixtureDirectory = join(import.meta.dir, '..', 'replay-fixtures');
const expectedFixtureCount = 11;
const textDecoder = new TextDecoder();
const binaryFixtureGlob = new Bun.Glob('*.bin');
const fixtureFiles = [...binaryFixtureGlob.scanSync(checkpointFixtureDirectory)].toSorted();

function deserializeSnapshot(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const readUint32 = (): number => {
    if (offset + 4 > bytes.byteLength) {
      throw new Error('Snapshot ended while reading a uint32 field');
    }

    const value = view.getUint32(offset, true);
    offset += 4;
    return value;
  };

  const readBytes = (length: number): Uint8Array => {
    if (offset + length > bytes.byteLength) {
      throw new Error('Snapshot ended while reading an entry field');
    }

    const value = bytes.slice(offset, offset + length);
    offset += length;
    return value;
  };

  const count = readUint32();
  const map = new Map<string, Uint8Array>();

  for (let index = 0; index < count; index += 1) {
    const keyLength = readUint32();
    const keyBytes = readBytes(keyLength);
    const key = textDecoder.decode(keyBytes);
    const valueLength = readUint32();
    const value = readBytes(valueLength);
    map.set(key, value);
  }

  if (offset !== bytes.byteLength) {
    throw new Error('Snapshot contains trailing bytes');
  }

  return map;
}

async function populateStorage(storage: Storage, snapshot: Map<string, Uint8Array>): Promise<void> {
  for (const [key, value] of snapshot) {
    await storage.put(key, value);
  }
}

async function loadJsonFixture(scenario: string): Promise<TraceFixture> {
  const value = await Bun.file(`${replayFixtureDirectory}/${scenario}.json`).json();
  return value as TraceFixture;
}

describe('checkpoint fixture scenario coverage', () => {
  it('keeps checkpoint fixtures and registered scenario handlers in sync', async () => {
    const onDisk = new Set<string>();
    for (const fixtureFile of fixtureFiles) {
      const scenario = fixtureFile.replace(/\.bin$/, '');
      const fixture = await loadJsonFixture(scenario);
      expect(fixture.scenario).toBe(scenario);
      onDisk.add(fixture.scenario);
    }
    const registered = new Set(scenarioNames);
    expect([...onDisk].toSorted()).toEqual([...registered].toSorted());
  });
});

/**
 * The supported durable store: a Bun SQLite file on disk, which `storageBackends` only offers in
 * memory (COR-3054). Each snapshot is written to a fresh file in a temporary directory.
 */
const onDiskBunSqliteBackend: StorageBackendDescriptor = {
  name: 'BunSQLiteStorage (on disk)',
  factory: () => {
    const directory = mkdtempSync(join(tmpdir(), 'weft-checkpoint-compat-'));
    const storage = new BunSQLiteStorage(join(directory, 'weft.sqlite'));
    return {
      storage,
      cleanup: () => {
        storage[Symbol.dispose]();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  },
};

for (const backend of [...storageBackends, onDiskBunSqliteBackend]) {
  describe(`checkpoint compatibility fixtures [${backend.name}]`, () => {
    let engine: Engine | undefined;
    let cleanup: (() => void | Promise<void>) | undefined;

    afterEach(async () => {
      await teardown(engine, cleanup);
      engine = undefined;
      cleanup = undefined;
    });

    it('has the expected fixture count', () => {
      expect(fixtureFiles).toHaveLength(expectedFixtureCount);
    });

    for (const fixtureFile of fixtureFiles) {
      it(`reads ${fixtureFile}`, async () => {
        const scenario = fixtureFile.replace(/\.bin$/, '');
        const fixture = await loadJsonFixture(scenario);
        const bytes = await Bun.file(`${checkpointFixtureDirectory}/${fixtureFile}`).bytes();
        const snapshot = deserializeSnapshot(bytes);
        const result = backend.factory();
        cleanup = result.cleanup;
        await populateStorage(result.storage, snapshot);
        engine = new Engine({ storage: result.storage });
        registerScenarioHandlers(engine, scenario);

        const workflowId = fixture.finalState.id;
        expect(await engine.get(workflowId)).toEqual(fixture.finalState);
        expect(await engine.getTimeline(workflowId)).toEqual(fixture.timeline);
        expect(await engine.getEvents(workflowId)).toEqual(fixture.events);

        const recoveredHandles = await engine.recoverAll();
        expect(recoveredHandles).toHaveLength(0);

        if (scenario === 'fork-from-checkpoint') {
          const forkedWorkflows = await engine.list({ type: 'fork-from-checkpoint' });
          expect(forkedWorkflows.total).toBe(2);
          expect(forkedWorkflows.items.map((item) => item.status).toSorted()).toEqual([
            'completed',
            'completed',
          ]);
        }
      });
    }
  });
}
