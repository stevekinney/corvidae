/**
 * COR-3235 — which run a "Run now" started, or queued, so that whoever asked can be recorded on it
 * before it goes. Weft mints the run's id inside the call, in both cases before the run is launched,
 * and nothing it tells a fire says who asked.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const presses = new AsyncLocalStorage<{ note: ((runId: string) => void) | undefined }>();

/** Runs `press`, calling `note` with the id of the run it makes. */
export function notingPressedRun<T>(
  note: (runId: string) => void,
  press: () => Promise<T>,
): Promise<T> {
  return presses.run({ note }, press);
}

/** The engine's identifiers: the host's own or a random one, told to the press making them. */
export function pressedRunIdentifiers(generate: (() => string) | undefined): () => string {
  return () => {
    const runId = generate?.() ?? crypto.randomUUID();
    const press = presses.getStore();
    // The first id only: what a run of this press goes on to start was not asked for by it.
    press?.note?.(runId);
    if (press !== undefined) press.note = undefined;
    return runId;
  };
}
