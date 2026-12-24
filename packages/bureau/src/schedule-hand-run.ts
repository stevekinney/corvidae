/**
 * COR-3235 — which run a "Run now" started, or queued, so that whoever asked can be recorded on it
 * before it goes. Weft mints the run's id inside the call, in both cases before the run is launched,
 * and nothing it tells a fire says who asked.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const presses = new AsyncLocalStorage<{ note: ((runId: string) => void) | undefined }>();

/**
 * Runs `press`, calling `note` with every id made until it answers. A schedule that changes under
 * the press is decided again under another id, so no one id is known to be the run's. A run that
 * starts one of its own meanwhile has whoever pressed on it already.
 */
export async function notingPressedRun<T>(
  note: (runId: string) => void,
  press: () => Promise<T>,
): Promise<T> {
  const pressed: { note: ((runId: string) => void) | undefined } = { note };
  try {
    return await presses.run(pressed, press);
  } finally {
    // What the press left running keeps this context, and asked nobody for what it starts later.
    pressed.note = undefined;
  }
}

/** The engine's identifiers: the host's own or a random one, told to the press making them. */
export function pressedRunIdentifiers(generate: (() => string) | undefined): () => string {
  return () => {
    const runId = generate?.() ?? crypto.randomUUID();
    presses.getStore()?.note?.(runId);
    return runId;
  };
}
