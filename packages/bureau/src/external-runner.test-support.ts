/**
 * A runner a test drives by hand (COR-3134): each turn it is asked to run is a {@link ControlledTurn}
 * the test feeds events and ends, so a test decides what the runner yields and when it stops. It
 * stands in for any agent runtime behind Operative's external-runner port and imports Operative only.
 */
import type { ExternalRunner, ExternalTurnEvent, ExternalTurnInput } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';

/** One turn the runner was asked to run, and the hand that drives it. */
export interface ControlledTurn {
  /** What the runner was given: the message, the saved state, the approvals, `claimInput`, the signal. */
  readonly input: ExternalTurnInput;
  /** Yields an event from the turn. */
  emit(event: ExternalTurnEvent): void;
  /** Ends the turn's iterator as a runner that finished. */
  finish(): void;
  /** Ends the turn's iterator with a throw, as a runner whose process died. */
  fail(error: Error): void;
}

export interface ControlledRunner {
  readonly runner: ExternalRunner;
  /** Every turn asked of the runner, in order. */
  readonly turns: ControlledTurn[];
  /** Resolves with the `index`th turn once the runner has been asked for it. */
  turn(index: number): Promise<ControlledTurn>;
}

export interface ControlledRunnerOptions {
  /** Ends a turn's iterator as soon as its signal aborts, as a runner that stops when told. Default true. */
  readonly endOnAbort?: boolean;
}

type Item = { readonly event: ExternalTurnEvent } | { readonly end: true; readonly error?: Error };

/** A runner named `name` whose turns a test feeds. */
export function createControlledRunner(
  name = 'controlled',
  options: ControlledRunnerOptions = {},
): ControlledRunner {
  const turns: ControlledTurn[] = [];
  const endOnAbort = options.endOnAbort ?? true;

  const runner: ExternalRunner = {
    name,
    runTurn(input) {
      const queue: Item[] = [];
      let wake: (() => void) | undefined;
      let ended = false;
      const push = (item: Item): void => {
        if (ended) return;
        if ('end' in item) ended = true;
        queue.push(item);
        wake?.();
      };
      turns.push({
        input,
        emit: (event) => push({ event }),
        finish: () => push({ end: true }),
        fail: (error) => push({ end: true, error }),
      });
      if (endOnAbort) {
        input.signal.addEventListener('abort', () => push({ end: true }), { once: true });
      }
      return {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const item = queue.shift();
            if (item === undefined) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
              wake = undefined;
              continue;
            }
            if ('event' in item) {
              yield item.event;
              continue;
            }
            if (item.error !== undefined) throw item.error;
            return;
          }
        },
      };
    },
  };

  return {
    runner,
    turns,
    async turn(index) {
      await waitUntil(() => turns[index] !== undefined, {
        message: `the runner was asked for turn ${index}`,
      });
      return turns[index]!;
    },
  };
}
