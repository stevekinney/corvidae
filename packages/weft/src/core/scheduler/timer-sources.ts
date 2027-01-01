import { type Storage, tryDecodeStorageKeyComponent } from '@lostgradient/storage';
import { decode } from '../codec.ts';
import type { TimerEntry } from '../types.ts';
import { isTimerEntry } from './timer-batch.ts';

export type ScannedTimerEntry = {
  key: string;
  entry: TimerEntry;
};

/** Told of an entry whose value cannot be decoded. It stays stored, and is stepped over. */
export type UndecodableTimerListener = (key: string, error: unknown) => void;

export type TimerSource = {
  iterator: AsyncIterator<[string, Uint8Array]>;
  next: ScannedTimerEntry | null;
  readNext: (
    iterator: AsyncIterator<[string, Uint8Array]>,
    storage: Storage,
    onUndecodable: UndecodableTimerListener,
  ) => Promise<ScannedTimerEntry | null>;
};

function decodes(value: Uint8Array): boolean {
  try {
    decode(value);
    return true;
  } catch {
    return false;
  }
}

/** The next entry whose value decodes, or `null` when none is left. */
async function readNextDecoded(
  iterator: AsyncIterator<[string, Uint8Array]>,
  onUndecodable: UndecodableTimerListener,
): Promise<{ readonly key: string; readonly decoded: unknown } | null> {
  while (true) {
    const next = await iterator.next();
    if (next.done) return null;
    const [key, value] = next.value;
    try {
      return { key, decoded: decode(value) };
    } catch (error) {
      onUndecodable(key, error);
    }
  }
}

/**
 * Who a timer delivery is on behalf of, for the in-flight guard. A schedule's callback is a tick
 * that can run for as long as a backfilled run's turn, and it re-arms the schedule's next entry
 * under another key while it is still going, so every entry of one schedule has one owner: the
 * schedule. Every other timer kind is its own owner, by its entry key.
 */
export function timerOwnerOf(timer: ScannedTimerEntry): string {
  return timer.entry.kind === 'schedule'
    ? `schedule:${timer.entry.workflowId}`
    : `entry:${timer.key}`;
}

export function compareScannedTimerEntries(
  left: ScannedTimerEntry,
  right: ScannedTimerEntry,
): number {
  if (left.entry.fireAt !== right.entry.fireAt) {
    return left.entry.fireAt - right.entry.fireAt;
  }

  return left.key.localeCompare(right.key);
}

export async function readNextScannedTimerEntry(
  iterator: AsyncIterator<[string, Uint8Array]>,
  storage: Storage,
  onUndecodable: UndecodableTimerListener,
): Promise<ScannedTimerEntry | null> {
  while (true) {
    const next = await readNextDecoded(iterator, onUndecodable);
    if (next === null) return null;
    const { key, decoded } = next;
    if (!isTimerEntry(decoded)) {
      console.error(`Corrupted timer entry at ${key}: removing`);
      await storage.delete(key);
      continue;
    }

    return { key, entry: decoded };
  }
}

async function readNextWorkflowTimerEntry(
  iterator: AsyncIterator<[string, Uint8Array]>,
  storage: Storage,
  kind: 'terminal-cleanup' | 'teardown',
  onUndecodable: UndecodableTimerListener,
): Promise<ScannedTimerEntry | null> {
  const { diagnosticName, prefix } =
    kind === 'terminal-cleanup'
      ? { diagnosticName: 'terminal cleanup', prefix: 'wf-cleanup:' }
      : { diagnosticName: 'teardown timer', prefix: 'wf-teardown:' };

  while (true) {
    const next = await readNextDecoded(iterator, onUndecodable);
    if (next === null) return null;
    const { key, decoded: decodedWorkflowId } = next;
    const separatorIndex = key.indexOf(':', prefix.length);
    const fireAtValue =
      separatorIndex === -1 ? Number.NaN : Number(key.slice(prefix.length, separatorIndex));
    const timerId =
      separatorIndex === -1 ? null : tryDecodeStorageKeyComponent(key.slice(separatorIndex + 1));

    if (
      !Number.isSafeInteger(fireAtValue) ||
      fireAtValue < 0 ||
      timerId === null ||
      typeof decodedWorkflowId !== 'string'
    ) {
      console.error(`Corrupted ${diagnosticName} entry at ${key}: removing`);
      await storage.delete(key);
      continue;
    }

    return {
      key,
      entry: {
        id: timerId,
        workflowId: decodedWorkflowId,
        fireAt: fireAtValue,
        kind,
      },
    };
  }
}

export async function readNextTerminalCleanupTimerEntry(
  iterator: AsyncIterator<[string, Uint8Array]>,
  storage: Storage,
  onUndecodable: UndecodableTimerListener,
): Promise<ScannedTimerEntry | null> {
  return readNextWorkflowTimerEntry(iterator, storage, 'terminal-cleanup', onUndecodable);
}

export async function readNextTeardownTimerEntry(
  iterator: AsyncIterator<[string, Uint8Array]>,
  storage: Storage,
  onUndecodable: UndecodableTimerListener,
): Promise<ScannedTimerEntry | null> {
  return readNextWorkflowTimerEntry(iterator, storage, 'teardown', onUndecodable);
}

/** The key prefixes a tick scans, one per timer source, each ordered by the time in its key. */
const TIMER_KEY_PREFIXES = [
  'wf-deadline:',
  'wf-delayed:',
  'schedule-due:',
  'wf-cleanup:',
  'wf-teardown:',
] as const;

/**
 * Maximum timers read per timer source in one scan. A larger backlog stays durable and is drained
 * by later ticks, bounding per-tick memory and callback work while preserving retry semantics.
 */
const TIMER_SCAN_LIMIT_PER_SOURCE = 1_000;

/**
 * Maximum entries read per timer source in one scan, those that cannot be decoded included. They
 * stay stored and are no timers, so a scan reads on behind them, up to here.
 */
const ENTRY_SCAN_LIMIT_PER_SOURCE = 10_000;

/** The stored timers of one source in the order of their time, and the undecodable ones among them. */
export async function* scanTimers(
  storage: Storage,
  prefix: string,
  { firstPage = TIMER_SCAN_LIMIT_PER_SOURCE, ...range }: { firstPage?: number; lt?: string } = {},
): AsyncGenerator<[string, Uint8Array], void, undefined> {
  let bounds: { lt?: string; gt?: string } = range;
  let limit = firstPage;
  let timers = 0;
  let read = 0;
  while (read < ENTRY_SCAN_LIMIT_PER_SOURCE) {
    let found = 0;
    for await (const entry of storage.scan(prefix, { ...bounds, limit })) {
      found += 1;
      bounds = { ...range, gt: entry[0] };
      if (decodes(entry[1])) timers += 1;
      yield entry;
      if (timers === TIMER_SCAN_LIMIT_PER_SOURCE) return;
    }
    if (found < limit) return;
    read += found;
    limit = Math.min(TIMER_SCAN_LIMIT_PER_SOURCE, ENTRY_SCAN_LIMIT_PER_SOURCE - read);
  }
}

/** How many entries one read for a source's first timer asks for. The first nearly always names it. */
const FIRST_TIMER_PAGE = 8;

/** The time a timer key names, or `undefined` for a key that names none. */
function fireAtOfTimerKey(key: string, prefix: string): number | undefined {
  const separatorIndex = key.indexOf(':', prefix.length);
  if (separatorIndex === -1) return undefined;
  const fireAt = Number(key.slice(prefix.length, separatorIndex));
  return Number.isSafeInteger(fireAt) && fireAt >= 0 ? fireAt : undefined;
}

/**
 * The time of a source's first well-formed timer, found as far into the source as a tick's scan goes.
 */
async function readFirstFireAt(storage: Storage, prefix: string): Promise<number | undefined> {
  for await (const [key, value] of scanTimers(storage, prefix, { firstPage: FIRST_TIMER_PAGE })) {
    const fireAt = fireAtOfTimerKey(key, prefix);
    if (fireAt !== undefined && decodes(value)) return fireAt;
  }
  return undefined;
}

/**
 * The earliest `fireAt` among the stored timers of every kind, or `undefined` when there are none.
 * It only reads: a malformed key is stepped over and left for a tick to remove, and so is an entry
 * that cannot be decoded, which no tick delivers.
 */
export async function readEarliestTimerFireAt(storage: Storage): Promise<number | undefined> {
  let earliest: number | undefined;
  for (const prefix of TIMER_KEY_PREFIXES) {
    const fireAt = await readFirstFireAt(storage, prefix);
    if (fireAt !== undefined && (earliest === undefined || fireAt < earliest)) earliest = fireAt;
  }
  return earliest;
}

export async function advanceTimerSource(
  timerSource: TimerSource,
  storage: Storage,
  onUndecodable: UndecodableTimerListener,
): Promise<void> {
  timerSource.next = await timerSource.readNext(timerSource.iterator, storage, onUndecodable);
}

export function selectNextTimerSource(timerSources: TimerSource[]): TimerSource | undefined {
  let selectedSource: TimerSource | undefined;

  for (const timerSource of timerSources) {
    if (timerSource.next === null) {
      continue;
    }

    if (
      selectedSource === undefined ||
      compareScannedTimerEntries(timerSource.next, selectedSource.next!) < 0
    ) {
      selectedSource = timerSource;
    }
  }

  return selectedSource;
}

/**
 * `true` for a timer kind whose `timer-idx:` reverse-index entry is safe to
 * delete unconditionally on fire, with no read-and-compare first.
 * `'terminal-cleanup'`/`'teardown'` get no reverse index at all (never
 * cancelled out-of-band). `'schedule'`/`'sleep'`/`'wait-condition'` are
 * EXCLUDED even though this function's signature still accepts them —
 * `scheduler-class.ts`'s `#buildTimerIndexDeleteOperation` checks those three
 * kinds and routes them through the lookup-and-compare path BEFORE ever
 * calling this function, because each can have its deterministic id re-armed
 * by a legitimate successor (schedule's own re-arm-on-every-tick; a
 * `start-new` replacement reusing a sleep/wait-condition id) while the
 * original fire is still being cleaned up.
 */
export function shouldDeleteTimerIndexWithoutLookup(entry: TimerEntry): boolean {
  return (
    entry.kind !== 'schedule' &&
    entry.kind !== 'terminal-cleanup' &&
    entry.kind !== 'teardown' &&
    entry.kind !== 'sleep' &&
    entry.kind !== 'wait-condition'
  );
}
