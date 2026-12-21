import type {
  ObservableLike,
  RuntimeClock,
  RuntimeServices,
  Subscription,
} from '@lostgradient/lifecycle';
import type { ConversationSnapshot } from 'conversationalist';

import type { ActiveRun } from '../create-run';
import type { FinishReason, StepResult, TokenUsage } from '../types';
import type { StoreEventMap } from './events';

/**
 * `'aborting'` (AB-205/AB-37) is a transitional status: `Bureau.abortRun`
 * reports it the moment an abort is requested but before the underlying
 * `ActiveRun.abort()` call's teardown has settled. `Store`'s own `RunState`
 * (`store.ts`) never writes this value itself — it only ever transitions
 * `'running'` directly to a terminal status when the run's own terminal
 * event fires — so `'aborting'` is surfaced only by a caller (Bureau) layering
 * its own in-flight-abort tracking on top of a still-`'running'` `RunState`.
 */
export type RunStatus = 'running' | 'aborting' | 'completed' | 'error' | 'aborted';

export interface Action {
  readonly sequence: number;
  readonly runId: string;
  readonly type: string;
  readonly detail: unknown;
  readonly timestamp: number;
  /**
   * When a page says it happened, present only on a store given a display clock (COR-3319).
   * {@link Action.timestamp} is what is stored, audited and compared; this is held in memory only.
   */
  readonly displayedAt?: number;
}

export interface RunState {
  readonly id: string;
  readonly status: RunStatus;
  readonly steps: readonly StepResult[];
  readonly usage: TokenUsage;
  readonly finishReason: FinishReason | undefined;
  readonly error: unknown;
  readonly snapshots: readonly ConversationSnapshot[];
  readonly actions: readonly Action[];
  readonly activeRun: ActiveRun;
}

export interface StoreState {
  readonly runs: ReadonlyMap<string, RunState>;
  readonly actions: readonly Action[];
}

export interface StoreOptions {
  maxActions?: number | undefined;
  maxSnapshots?: number | undefined;
  /**
   * The AB-92/AB-252/AB-253 injectable runtime-service seam. Resolved
   * exactly once at construction — omitted, this store reads the real
   * globals via `createDefaultRuntimeServices()`; a test composes its own
   * deterministic instance with `createManualRuntimeServices()` so action
   * timestamps and synthetic run ids are fully time-controlled.
   */
  runtime?: RuntimeServices | undefined;
  /** The clock of each action's {@link Action.displayedAt}; without one an action has none. */
  displayClock?: RuntimeClock | undefined;
}

export type StoreListener = (state: StoreState, action: Action) => void;
export type Unsubscribe = () => void;

export type StoreEventType = keyof StoreEventMap & string;

export interface Store {
  register(activeRun: ActiveRun, id?: string): string;
  getState(): StoreState;
  getRun(id: string): RunState | undefined;

  /**
   * Appends a synthetic {@link Action} to `runId`'s action log outside the
   * normal `activeRun.toObservable()` flow (AB-12 run-inspector timeline).
   *
   * Some journal-worthy transitions never pass through a run's own event
   * emitter — most notably durable-recovery reattachment, which fires
   * before `register`'s subscription exists to observe it, and workflow
   * version-mismatch detection, which is reported via a plain callback (see
   * `WorkflowVersionMismatchEvent`'s JSDoc) rather than the per-run
   * `CombinedOperativeEventMap`. `recordAction` gives callers a supported
   * way to stamp those transitions into the same sequenced action log the
   * observable-driven path uses, so timeline consumers see one ordered
   * stream regardless of origin.
   *
   * A no-op when `runId` is not registered (there is no `RunState` to append
   * to) — mirrors `getRun`'s "no throw on unknown id" convention.
   */
  recordAction(runId: string, type: string, detail: unknown): void;

  /**
   * Ends a running run's record that no terminal event will end (COR-1614). Its `ActiveRun`
   * stopped driving it without one, because another process committed the run's outcome: a
   * durable run another Bureau cancelled or timed out. Stops observing the run, records `type`
   * with `detail` in the action log, and moves the run's status to `aborted` or `error` with
   * `detail.error`, so a reader of `getRun` or of the log sees the run end.
   *
   * Nothing reaches the run's own emitter, so no run hook or terminal listener fires for it: the
   * outcome is the committing process's to publish. A no-op for an unknown run, and for one that
   * is no longer `running`.
   */
  settleRun(
    runId: string,
    type: 'run.aborted' | 'run.error',
    detail: { readonly error: unknown } & Record<string, unknown>,
  ): void;

  /** Convenience subscribe overload: listener receives (state, action) on every action. */
  subscribe(listener: StoreListener): Unsubscribe;
  /** EventTarget-style subscribe for a single event type. */
  subscribe<K extends keyof StoreEventMap & string>(
    type: K,
    observerOrNext?:
      | {
          next?: (value: StoreEventMap[K]) => void;
          error?: (err: unknown) => void;
          complete?: () => void;
        }
      | ((value: StoreEventMap[K]) => void),
    error?: (err: unknown) => void,
    complete?: () => void,
  ): Subscription;

  addEventListener<K extends keyof StoreEventMap & string>(
    type: K,
    listener: ((event: StoreEventMap[K]) => void) | null,
    options?: boolean | AddEventListenerOptions,
  ): void;

  removeEventListener<K extends keyof StoreEventMap & string>(
    type: K,
    listener: ((event: StoreEventMap[K]) => void) | null,
    options?: boolean | EventListenerOptions,
  ): void;

  on<K extends keyof StoreEventMap & string>(type: K): ObservableLike<StoreEventMap[K]>;

  once<K extends keyof StoreEventMap & string>(
    type: K,
    listener: (event: StoreEventMap[K]) => void,
  ): void;

  toObservable(): ObservableLike<StoreEventMap[keyof StoreEventMap & string]>;

  events<K extends keyof StoreEventMap & string>(type: K): AsyncIterableIterator<StoreEventMap[K]>;

  complete(): void;
  readonly completed: boolean;

  /** Removes the run's record and drops its actions from the store-wide `actions` log. */
  removeRun(id: string): void;
  deregister(id: string): void;
  dispose(): void;
}
