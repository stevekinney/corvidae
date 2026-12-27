/**
 * `live.json`: what a serving `run` last knew of itself, and what `doctor` may say from it. The file
 * describes one process, named by its instance guard's token, so a record that is old, unreadable or
 * another process's is `unknown`, never healthy. It holds no secret and no text anyone else chose.
 */
import { join } from 'node:path';

import { WORKER_CAPABILITIES } from '@lostgradient/backchannel/worker-contracts';
import type { WorkerHostState, WorkerHostStatus } from '@lostgradient/worker-host';
import { z } from 'zod';

import { readPrivateFile, replacePrivateFile } from './private-file.ts';

const liveFileName = 'live.json';
/** The one name a record is written under before it takes its place. */
const stagedFileName = `${liveFileName}.tmp`;

/** How long an unchanged record stands before it is written again. */
const refreshMilliseconds = 10_000;
/** How old a record may be and still speak for the process that holds the guard. */
const freshMilliseconds = 30_000;

const states = [
  'connecting',
  'registered',
  'admitting',
  'draining',
  'stopped',
] as const satisfies readonly WorkerHostState[];

const recordSchema = z.strictObject({
  version: z.literal(1),
  holder: z.string().min(1),
  state: z.enum(states),
  healthy: z.boolean(),
  ready: z.boolean(),
  capabilities: z.array(z.enum(WORKER_CAPABILITIES)),
  lastRegistration: z.iso.datetime().nullable(),
  writtenAt: z.iso.datetime(),
});

type LiveRecord = z.infer<typeof recordSchema>;

/**
 * Keeps the record of one serving process: given each look at its host, it replaces the file when
 * what it says changed or has stood for ten seconds. A write that fails is reported and tried again
 * at the next look, and never ends the Worker.
 */
export function createLiveRecorder({
  home,
  holder,
  now,
  report,
}: {
  readonly home: string;
  readonly holder: string;
  readonly now: () => number;
  readonly report: { say(): void; changed(): void };
}) {
  /** A host starts by connecting. */
  let previous: WorkerHostState = 'connecting';
  let lastRegistration: string | null = null;
  let written: { readonly facts: string; readonly at: number } | undefined;

  return (status: Pick<WorkerHostStatus, 'state' | 'healthy' | 'ready' | 'capabilities'>): void => {
    const { state, healthy, ready, capabilities } = status;
    const at = now();
    if (previous === 'connecting' && (state === 'registered' || state === 'admitting'))
      lastRegistration = new Date(at).toISOString();
    previous = state;
    const facts = JSON.stringify([state, healthy, ready, capabilities, lastRegistration]);
    // A clock set back would otherwise leave a record from the future standing.
    const stands =
      written !== undefined && at >= written.at && at - written.at < refreshMilliseconds;
    if (stands && facts === written!.facts) return;
    const record = {
      version: 1,
      holder,
      state,
      healthy,
      ready,
      capabilities,
      lastRegistration,
      writtenAt: new Date(at).toISOString(),
    };
    try {
      // Not flushed to disk: after a power cut its process is gone, and it says nothing anyway.
      replacePrivateFile(join(home, liveFileName), `${JSON.stringify(record)}\n`, {
        staged: join(home, stagedFileName),
        durable: false,
      });
    } catch {
      report.say();
      return;
    }
    written = { facts, at };
    report.changed();
  };
}

/** The record, or `undefined` when there is none this version can vouch for. Nothing is changed. */
function readRecord(home: string): LiveRecord | undefined {
  try {
    const text = readPrivateFile(join(home, liveFileName));
    return text === undefined ? undefined : recordSchema.parse(JSON.parse(text));
  } catch {
    // Its message would carry the path or the file's own text, and `doctor` prints neither.
    return undefined;
  }
}

/** The part of `doctor`'s report that only a record can answer. */
type RecordedState = {
  readonly state: WorkerHostState | 'unknown';
  readonly healthy: boolean | 'unknown';
  readonly ready: boolean | 'unknown';
  readonly capabilities: readonly string[] | 'unknown';
  readonly lastRegistration: string;
};

/**
 * What the record at `home` still says, given who holds the instance guard. A live holder's own
 * fresh record is believed. With the guard free, only a record of having stopped is.
 */
export function readLiveState(
  home: string,
  guard: { readonly state: string; readonly token?: string | undefined },
  now: () => number,
): RecordedState {
  const record = readRecord(home);
  const lastRegistration = record?.lastRegistration ?? 'unknown';
  const unknown = {
    state: 'unknown',
    healthy: 'unknown',
    ready: 'unknown',
    capabilities: 'unknown',
    lastRegistration,
  } as const;
  if (record === undefined) return unknown;
  const { state, healthy, ready, capabilities } = record;
  if (guard.state === 'free')
    return state === 'stopped'
      ? { state, healthy: false, ready: false, capabilities, lastRegistration }
      : unknown;
  const age = now() - Date.parse(record.writtenAt);
  const speaks =
    guard.state === 'held' && record.holder === guard.token && age >= 0 && age <= freshMilliseconds;
  return speaks ? { state, healthy, ready, capabilities, lastRegistration } : unknown;
}
