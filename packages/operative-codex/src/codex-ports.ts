import type {
  CodexAppServerOptions,
  CodexTurnEvent,
  CodexTurnParameters,
  CodexTurnResult,
  ThreadStartParams,
} from '@lostgradient/codex-app-server';
import type { BillingSource } from '@lostgradient/operative';

/** The turn a client runs: its events, its final result, and the way to ask it to stop. */
export interface CodexTurnPort extends AsyncIterable<CodexTurnEvent> {
  readonly id: string;
  readonly result: Promise<CodexTurnResult>;
  interrupt(): Promise<void>;
}

/** The thread a client started. */
export interface CodexThreadPort {
  readonly id: string;
  startTurn(input: string, parameters?: CodexTurnParameters): Promise<CodexTurnPort>;
}

/** What the tool needs of `CodexAppServerClient`, so a test can stand in for the process. */
export interface CodexClientPort {
  /** The billing source selected by the host for this client, when known. */
  readonly billing?: 'plan-token' | 'api-key';
  startThread(parameters?: ThreadStartParams): Promise<CodexThreadPort>;
  /**
   * Closes the client. A client that waits for a turn still being created waits no longer than
   * `deadline`, so a caller that has already started a bounded stop keeps one bound.
   */
  close(options?: { readonly deadline?: Promise<unknown> }): Promise<void>;
}

/**
 * COR-3643 — who a turn of a client bills, as a run records it. A client whose host did not say is
 * `unknown`, never a guess.
 */
export function codexBillingSource(billing: CodexClientPort['billing']): BillingSource {
  if (billing === 'plan-token') return 'plan';
  return billing === 'api-key' ? 'api-key' : 'unknown';
}

/** Starts a client. The default is `CodexAppServerClient.start`. */
export type StartCodexClient = (options: CodexAppServerOptions) => Promise<CodexClientPort>;
