import { readdirSync } from 'node:fs';

import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

const fixture = new URL('./weft-durable-object.workerd-fixture.ts', import.meta.url).pathname;
const crashFixture = new URL('./weft-durable-object-crash.workerd-fixture.ts', import.meta.url)
  .pathname;
const weftTests = new URL('../../../packages/weft/tests/', import.meta.url);
const checkpointCompatibility = new URL('checkpoint-compat/', weftTests);
const replayFixtures = new URL('replay-fixtures/', weftTests);

/**
 * The entries of a frozen snapshot, as `[key, base64 value]`. The layout is the one
 * `checkpoint-compat.test.ts` reads: a count, then for each entry a length-prefixed key and a
 * length-prefixed value, all lengths 32-bit little-endian.
 */
function snapshotEntries(bytes: Uint8Array): [string, string][] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const readLength = (): number => {
    const length = view.getUint32(offset, true);
    offset += 4;
    return length;
  };
  const readBytes = (length: number): Uint8Array => {
    const slice = bytes.slice(offset, offset + length);
    offset += length;
    return slice;
  };
  const count = readLength();
  const entries: [string, string][] = [];
  for (let index = 0; index < count; index += 1) {
    const key = new TextDecoder().decode(readBytes(readLength()));
    entries.push([key, Buffer.from(readBytes(readLength())).toString('base64')]);
  }
  return entries;
}

/** Every frozen snapshot with the replay fixture that says what an engine reads from it. */
async function frozenSnapshots(): Promise<string> {
  const snapshots: Record<string, unknown> = {};
  for (const file of readdirSync(checkpointCompatibility).filter((name) => name.endsWith('.bin'))) {
    const scenario = file.replace(/\.bin$/, '');
    const bytes = await Bun.file(new URL(file, checkpointCompatibility)).bytes();
    const fixture: unknown = await Bun.file(new URL(`${scenario}.json`, replayFixtures)).json();
    snapshots[scenario] = { entries: snapshotEntries(bytes), fixture };
  }
  return JSON.stringify(snapshots);
}

// The engine runs inside a SQLite-backed Durable Object whose alarm is its only clock.
await runSuiteInWorkerd({
  suite: new URL('./weft-durable-object.workerd-suite.ts', import.meta.url).pathname,
  durableObjects: {
    ENGINE_HOST: { className: 'EngineHost', useSQLite: true },
    MAINTENANCE_HOST: { className: 'MaintenanceEngineHost', useSQLite: true },
    CRASH_HOST: { className: 'CrashEngineHost', useSQLite: true },
  },
  durableObjectClasses: {
    EngineHost: fixture,
    MaintenanceEngineHost: fixture,
    CrashEngineHost: crashFixture,
  },
  bindings: { FROZEN_SNAPSHOTS: await frozenSnapshots() },
});
