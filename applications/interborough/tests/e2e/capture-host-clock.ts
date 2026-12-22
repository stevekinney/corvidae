/**
 * The clocks the end-to-end host stamps what it seeds with during a design-review capture. The
 * browser's clock is pinned to the sample world's "now" (`capture-clock.ts`), but the host drew its
 * times from the real one, so two boots of one revision read differently (COR-3148): the seeded
 * order-processing run said "Last run 12:48 PM" in one capture and "12:51 PM" in the next, and the
 * sample world's Storage keys carried the milliseconds its seed took (`<instant>:<sequence>` keys
 * of the audit log). A chat's own times are a third clock, held still for the whole capture
 * (COR-3319). Outside a capture every clock is the real one, because the specifications read what the
 * host stamps against the real time.
 *
 * Each clock is handed to what stamps with it, and the global `Date` is never moved: a host compares
 * `Date` with the times of files, and one set back before its panels' sources were written stores no
 * built panel, so every host in the process builds all of them again (`panel-build-cache.ts`,
 * COR-3319).
 *
 * @module capture-host-clock
 */
import type { RuntimeClock } from '@lostgradient/operative';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';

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

/** A host's display clock in a capture: it reads one instant however long the host has run. */
export interface HeldDisplayClock extends RuntimeClock {
  /**
   * Moves the clock `milliseconds` forward, once, when `wait` milliseconds of real time have passed,
   * and holds it still there. An approval's expiry is judged on this clock, so a proof that waits for
   * one to lapse has to move it (`regeneration-proof-agent.ts`), as has a scripted child that shows
   * how long it ran (`codex-delegation-agent.ts`).
   */
  readonly moveAfter: (wait: number, milliseconds: number) => void;
}

/**
 * The clock of the times the end-to-end and Codex hosts show in a chat (`HostOptions.displayClock`):
 * in a capture, held at the sample world's "now", which is also what the page's clock reads, so every
 * boot shows the same times and a step reads as taking no time; otherwise `undefined`, which leaves
 * the host as it is (COR-3319). The host's leases and timers run on in real time either way.
 */
export function captureDisplayClock(
  capturing: boolean = captureClock() !== undefined,
  realNow: () => number = Date.now,
): HeldDisplayClock | undefined {
  if (!capturing) return undefined;
  let instant = SAMPLE_NOW_MILLISECONDS;
  let moves: readonly { readonly due: number; readonly milliseconds: number }[] = [];
  const now = (): number => {
    const real = realNow();
    for (const { due, milliseconds } of moves) if (due <= real) instant += milliseconds;
    moves = moves.filter(({ due }) => due > real);
    return instant;
  };
  return {
    now,
    nowISO: () => new Date(now()).toISOString(),
    moveAfter: (wait, milliseconds) => {
      moves = [...moves, { due: realNow() + wait, milliseconds }];
    },
  };
}

/**
 * The name the direct Codex host's home folder has in a capture, per kind of host: six characters
 * after `codex-e2e-`, as `mkdtemp`'s are, because the chat shows the path and a longer one wraps a
 * Reviews input onto stacked fields.
 */
const CAPTURE_CODEX_HOME_NAMES = {
  fixed: 'codex-e2e-static',
  restartable: 'codex-e2e-rstart',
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
