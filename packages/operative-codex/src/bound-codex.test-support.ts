/**
 * The host's side of a bound run, as throwaway fixtures: the authority, the admission policy, the
 * failure record and the credential store of `@lostgradient/model-connections`, plus the fake
 * daemon, the connection binding and the two existing runners built on its `start` functions. Every
 * protected fact lives in these host records, and no live account is touched.
 */
import { createProviderAdmission, type ModelConnection } from '@lostgradient/model-connections';
import {
  createCountingCredentialReader,
  createFakeAdmissionAuthority,
  createFakeAuthority,
  createFakeFailureRecorder,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleConnection,
} from '@lostgradient/model-connections/testing';
import type { ExternalTurnEvent, ExternalTurnInput } from '@lostgradient/operative';
import { createChildRunRegistry } from '@lostgradient/operative';
import { Conversation } from 'conversationalist';

import {
  createCodexConnectionBinding,
  type CodexConnectionBindingOptions,
} from './codex-connection-binding.ts';
import { createCodexBoundStarts } from './create-codex-bound-starts.ts';
import { createCodexDelegationTool, type InterruptTimer } from './create-codex-delegation-tool.ts';
import {
  createCodexSessionRunner,
  type CodexSessionRunnerOptions,
} from './create-codex-session-runner.ts';
import { createFakeApprovals, memoryJournal } from './fake-codex-client.test-support.ts';
import { createFakeDaemon } from './fake-codex-daemon.test-support.ts';

/** Stands in for a bearer value. It must never appear in anything a run reports. */
export const SENTINEL = 'sentinel-bearer-value-7d1f';
export const KEY_SENTINEL = 'sentinel-api-key-value-93ac';

export function codexConnection(
  overrides: Partial<Omit<ModelConnection, 'reference'>> & { reference?: string | undefined } = {},
): ModelConnection {
  return exampleConnection({
    id: 'codex-plan',
    runtime: 'local',
    audience: 'user-installation',
    auth: 'plan',
    billing: 'plan',
    purpose: 'agent-harness',
    reference: 'vault/plan',
    ...overrides,
  });
}

export type Gate = PromiseWithResolvers<void>;

export function gate(): Gate {
  return Promise.withResolvers<void>();
}

/** What a runner turn produced: every event it yielded, and the error it ended with, if any. */
export interface TurnOutcome {
  readonly events: ExternalTurnEvent[];
  readonly error: unknown;
}

/** Drains a runner turn in the background. It never rejects: the error is part of the outcome. */
export async function collectTurn(turn: AsyncIterable<ExternalTurnEvent>): Promise<TurnOutcome> {
  const events: ExternalTurnEvent[] = [];
  try {
    for await (const event of turn) events.push(event);
  } catch (error) {
    return { events, error };
  }
  return { events, error: undefined };
}

/** The error a drained turn ended with, or `undefined` when it ended cleanly. */
export async function errorOf(outcome: Promise<TurnOutcome>): Promise<unknown> {
  const settled = await outcome;
  return settled.error;
}

export function hostFixture() {
  const connection = codexConnection();
  const keyConnection = codexConnection({
    id: 'codex-key',
    auth: 'api-key',
    billing: 'api-key',
    reference: 'vault/key',
  });
  const canonical = (value: ModelConnection) => ({
    memberOfWorkspace: true,
    grantedOrganizations: [] as string[],
    connection: value,
  });
  const authority = createFakeAuthority({
    [connection.id]: canonical(connection),
    [keyConnection.id]: canonical(keyConnection),
  });
  const policy = createFakeAdmissionAuthority({
    [connection.id]: exampleAdmissionSnapshot(connection),
    [keyConnection.id]: exampleAdmissionSnapshot(keyConnection),
  });
  const failures = createFakeFailureRecorder();
  const credentials = createCountingCredentialReader({
    'vault/plan': SENTINEL,
    'vault/key': KEY_SENTINEL,
  });
  const admission = createProviderAdmission({
    authority: authority.port,
    admission: policy.port,
    failures: failures.recorder,
    readCredential: credentials.readCredential,
  });
  const daemon = createFakeDaemon();
  /** The host's authorization epoch. Move it to sign out, sign in or revoke. */
  const epoch = { current: 1 };
  /** The waits a stop gives an interrupt, by hand: each ends when fired or when it is answered. */
  const interruptWaits: { milliseconds: number; fire: () => void }[] = [];
  const bindingOptions = (
    overrides: Partial<CodexConnectionBindingOptions> = {},
  ): CodexConnectionBindingOptions => ({
    admission,
    connection,
    request: exampleAdmissionRequest(connection),
    account: 'account-1',
    runtime: daemon.runtime,
    readEpoch: async () => epoch.current,
    ...overrides,
  });
  /** The functions that hold a runner to one binding: one binding for as long as they are used. */
  const byHand: InterruptTimer = (milliseconds, signal) =>
    new Promise<void>((resolve) => {
      interruptWaits.push({ milliseconds, fire: resolve });
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  const starts = (
    overrides: Partial<CodexConnectionBindingOptions> = {},
    interruptTimer: InterruptTimer = byHand,
  ) =>
    createCodexBoundStarts({
      binding: createCodexConnectionBinding(bindingOptions(overrides)),
      interruptTimer,
    });

  /** What the host's review surface saw, and the answer it gives. */
  const reviews: unknown[] = [];
  const review = { answer: 'approve' as 'approve' | 'deny', gate: undefined as Gate | undefined };
  const turnInput = (overrides: Partial<ExternalTurnInput> = {}): ExternalTurnInput => ({
    runId: 'run',
    sessionId: 'session',
    message: 'Check the changelog.',
    history: new Conversation().current,
    state: undefined,
    approvals: {
      request: async (request) => {
        reviews.push(request);
        await review.gate?.promise;
        return review.answer;
      },
    },
    claimInput: async () => [],
    signal: new AbortController().signal,
    ...overrides,
  });

  /** A direct session: the existing runner, held to one binding by the bound starts. */
  const session = (
    bound: ReturnType<typeof starts> = starts(),
    extra: Partial<CodexSessionRunnerOptions> = {},
  ) =>
    createCodexSessionRunner({
      directory: '/work/app',
      model: 'model-1',
      client: { codexHome: '/work/home' },
      start: bound.start,
      connectTurn: bound.start,
      reconnectTurn: bound.reconnect,
      ...extra,
    });

  /** The delegation tool for a child, held to one binding, and the way to call it as a step does. */
  const delegation = (
    bound: ReturnType<typeof starts> = starts(),
    interruptTimer?: InterruptTimer,
  ) => {
    const approvals = createFakeApprovals();
    const journal = memoryJournal();
    const registry = createChildRunRegistry();
    const tool = createCodexDelegationTool({
      name: 'codex',
      directories: { app: '/work/app', docs: '/work/docs' },
      approvals,
      journal,
      start: bound.start,
      ...(interruptTimer === undefined ? {} : { interruptTimer }),
    });
    const call = (
      params: { task: string; directory: string },
      context: { signal?: AbortSignal; durableOperationKey?: string } = {},
    ): Promise<unknown> =>
      (tool as unknown as { rawExecute: (p: unknown, c: unknown) => Promise<unknown> }).rawExecute(
        params,
        {
          ...context,
          progress: () => undefined,
          executionContext: {
            childRegistry: registry,
            childEventEmitter: new EventTarget(),
            parentRunId: 'run-1',
          },
        },
      );
    return { tool, call, approvals, journal, registry };
  };

  return {
    connection,
    keyConnection,
    authority,
    policy,
    failures,
    credentials,
    admission,
    daemon,
    epoch,
    interruptWaits,
    reviews,
    review,
    bindingOptions,
    starts,
    turnInput,
    session,
    delegation,
    /** The host replaces the connection with a newer revision. */
    replace(): void {
      authority.set(connection.id, canonical({ ...connection, revision: connection.revision + 1 }));
    },
    /** The host removes the principal from the workspace. */
    revoke(): void {
      authority.set(connection.id, { ...canonical(connection), memberOfWorkspace: false });
    },
  };
}
