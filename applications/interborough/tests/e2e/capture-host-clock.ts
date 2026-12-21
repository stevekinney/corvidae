/**
 * The clocks the end-to-end host stamps what it seeds with during a design-review capture. The
 * browser's clock is pinned to the sample world's "now" (`capture-clock.ts`), but the host drew its
 * times from the real one, so two boots of one revision read differently (COR-3148): the seeded
 * order-processing run said "Last run 12:48 PM" in one capture and "12:51 PM" in the next, and the
 * sample world's Storage keys carried the milliseconds its seed took (`<instant>:<sequence>` keys
 * of the audit log). Outside a capture both clocks are the real one, because the specifications
 * read what the host stamps against the real time.
 *
 * @module capture-host-clock
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import { createOffsetRuntime, type OffsetRuntime } from '~/src/host/offset-runtime.ts';

import { captureClock } from './capture-clock.ts';

/**
 * How long before the sample world's "now" the fixture engine's clock starts, so the runs the
 * fixtures start at boot read as minutes old, and a seed that takes seconds stays inside one minute.
 */
const FIXTURE_ENGINE_LEAD_MILLISECONDS = 2 * 60_000;

/**
 * The fixture engine's clock: in a capture, the sample world's "now" less a lead, running forward in
 * real time from the moment of the call; otherwise the real clock.
 */
export function fixtureEngineClock(
  capturing: boolean = captureClock() !== undefined,
  realNow: () => number = Date.now,
): () => number {
  if (!capturing) return realNow;
  const offset = SAMPLE_NOW_MILLISECONDS - FIXTURE_ENGINE_LEAD_MILLISECONDS - realNow();
  return () => realNow() + offset;
}

/**
 * The runtime a Chat host stamps its messages, approvals, expiry times and step durations with: in a
 * capture, a clock that starts at the sample world's "now" less a lead and runs on in real time, so
 * a boot on any day stamps the same date and clock time (COR-3319); otherwise `undefined`, which
 * leaves the host on the real clock the specifications read what it stamps against.
 *
 * The clock runs; it is never held. A host's leases (the process lease, the approval-restore lease,
 * the outbox claim) and deadlines compare stamps against this clock, so a held clock would never
 * let a dead process's lease lapse, and the restart and reopen cases would wait for ever. What a
 * running clock leaves is the real time a spec takes between two frames.
 */
export function captureHostRuntime(
  capturing: boolean = captureClock() !== undefined,
  realNow: () => number = Date.now,
): OffsetRuntime | undefined {
  if (!capturing) return undefined;
  return createOffsetRuntime(SAMPLE_NOW_MILLISECONDS - FIXTURE_ENGINE_LEAD_MILLISECONDS, {
    realNow,
  });
}

/** The name the direct Codex host's home folder has in a capture, per kind of host. */
const CAPTURE_CODEX_HOME_NAMES = {
  fixed: 'codex-e2e-capture',
  restartable: 'codex-e2e-capture-restartable',
} as const;

/**
 * The folder a direct Codex chat host keeps its home, executable and working folder in. A fresh
 * `mkdtemp` folder names the working folder differently each boot, and the chat shows it, so in a
 * capture the folder has a fixed name (made empty afresh, as `mkdtemp`'s is) and every capture of
 * one revision reads the same path. Outside a capture it is the unique temporary folder it was.
 * A capture runs the end-to-end host once on a machine, so the fixed name is not shared.
 */
export async function createCodexHostHome(
  parent: string,
  restartable: boolean,
  capturing: boolean = captureClock() !== undefined,
): Promise<string> {
  if (!capturing) return mkdtemp(join(parent, 'codex-e2e-'));
  const home = join(
    parent,
    restartable ? CAPTURE_CODEX_HOME_NAMES.restartable : CAPTURE_CODEX_HOME_NAMES.fixed,
  );
  await rm(home, { recursive: true, force: true });
  await mkdir(home, { recursive: true });
  return home;
}

/** A real clock a seed can hold still, and let go from where it stands. */
export interface ThawableClock {
  /** The reading: held at one instant until {@link ThawableClock.thaw}, then running on from it. */
  readonly now: () => number;
  /** Lets the clock run forward from the instant it was held at. A clock already running is left. */
  readonly thaw: () => void;
}

/** A clock that reads one instant until it is thawed, then continues from that instant. */
export function createThawableClock(realNow: () => number = Date.now): ThawableClock {
  const frozenAt = realNow();
  let thawedAt: number | undefined;
  return {
    now: () => (thawedAt === undefined ? frozenAt : frozenAt + (realNow() - thawedAt)),
    thaw: () => {
      thawedAt ??= realNow();
    },
  };
}

/**
 * The real clock the sample world's seed runs its story on: held still while a capture seeds it, so
 * every record is stamped at the instant the story set; otherwise `undefined`, which leaves the
 * seed on the real clock. The caller thaws it once the seed has finished.
 */
export function sampleWorldSeedClock(
  capturing: boolean = captureClock() !== undefined,
): ThawableClock | undefined {
  return capturing ? createThawableClock() : undefined;
}
