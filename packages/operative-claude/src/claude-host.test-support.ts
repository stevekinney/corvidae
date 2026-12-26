/**
 * The host a test plays: real admission over records the test changes, and a failure recorder that
 * spends a selection only on `reauthorize` and `account-changed`.
 */

import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createProviderAdmission,
  type DispatchFailureReport,
  type ModelConnection,
} from '@lostgradient/model-connections';
import {
  createFakeAuthority,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleConnection,
  exampleSelection,
} from '@lostgradient/model-connections/testing';
import type {
  ChildApprovalOutcome,
  ChildApprovalRequest,
  ExternalApprovalGate,
  ExternalRunner,
  ExternalTurnEvent,
  ExternalTurnInput,
  JSONValue,
} from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';

import {
  createClaudeConnectionBinding,
  type ClaudeConnectionBinding,
} from './claude-connection-binding';
import { createClaudeRunner, type ClaudeRunnerOptions } from './claude-runner';
import { createFakeClaude, type FakeClaude, type FakeSession } from './fake-claude.test-support';

export const keyCanary = 'sk-ant-api03-canary-key';
export const promptCanary = 'canary-prompt-text';

export interface Directories {
  readonly directory: string;
  readonly stateDirectory: string;
  readonly outside: string;
}

export function createDirectories(): Directories {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'operative-claude-')));
  const directories = {
    directory: join(root, 'directory'),
    stateDirectory: join(root, 'state'),
    outside: join(root, 'outside'),
  };
  for (const path of Object.values(directories)) mkdirSync(path);
  return directories;
}

export interface ClaudeHost {
  readonly connection: () => ModelConnection;
  readonly binding: (account?: string) => ClaudeConnectionBinding;
  readonly reports: DispatchFailureReport[];
  /** Membership ends. */
  revoke(): void;
  restore(): void;
  /** A new revision with a new key, on the same selection. */
  replaceKey(key: string | null): void;
  /** The stored key changes with no new revision. */
  swapKey(key: string | null): void;
  advanceEpoch(): void;
  /** Holds the next read of the credential or the epoch until the test releases it. */
  hold(point: 'credential' | 'epoch'): Held;
}

interface Held {
  /** Resolves once the check has stopped here. */
  readonly reached: Promise<void>;
  release(): void;
}

export function createClaudeHost(
  overrides: Parameters<typeof exampleConnection>[0] = {},
): ClaudeHost {
  let connection = exampleConnection({
    purpose: 'agent-harness',
    runtime: 'local',
    ...overrides,
  });
  let member = true;
  let key: string | null = keyCanary;
  let epoch = 1;
  let blockedThrough = 0;
  const reports: DispatchFailureReport[] = [];
  const holds = new Map<'credential' | 'epoch', () => Promise<void>>();
  /** `read`'s value: taken at once, or after the hold on `point` is released. */
  function pass<Value>(point: 'credential' | 'epoch', read: () => Value): Promise<Value> {
    const wait = holds.get(point);
    holds.delete(point);
    return wait === undefined ? Promise.resolve(read()) : wait().then(read);
  }
  const authority = createFakeAuthority({});
  const publish = (): void =>
    authority.set(connection.id, {
      memberOfWorkspace: member,
      grantedOrganizations: [],
      connection,
    });
  publish();
  const admission = createProviderAdmission({
    authority: authority.port,
    admission: {
      lookup: async () =>
        exampleAdmissionSnapshot(connection, {
          selection: exampleSelection(connection),
          blockedThroughGeneration: blockedThrough,
        }),
    },
    failures: {
      recordFailure: async (report) => {
        reports.push(report);
        if (report.code === 'reauthorize' || report.code === 'account-changed') blockedThrough = 1;
      },
    },
    readCredential: () => pass('credential', () => key),
  });
  return {
    connection: () => connection,
    binding: (account = 'account-label') =>
      createClaudeConnectionBinding({
        admission,
        connection,
        request: exampleAdmissionRequest(connection),
        account,
        readEpoch: () => pass('epoch', () => epoch),
      }),
    hold: (point) => {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      holds.set(point, () => {
        reached.resolve();
        return released.promise;
      });
      return { reached: reached.promise, release: () => released.resolve() };
    },
    reports,
    revoke: () => {
      member = false;
      publish();
    },
    restore: () => {
      member = true;
      publish();
    },
    replaceKey: (next) => {
      key = next;
      connection = { ...connection, revision: connection.revision + 1 };
      publish();
    },
    swapKey: (next) => {
      key = next;
    },
    advanceEpoch: () => {
      epoch += 1;
    },
  };
}

interface Approvals {
  readonly gate: ExternalApprovalGate;
  readonly requests: (Omit<ChildApprovalRequest, 'parentRunId' | 'childRunId'> & {
    answer(outcome: ChildApprovalOutcome): void;
  })[];
}

function createApprovals(): Approvals {
  const requests: Approvals['requests'] = [];
  return {
    requests,
    gate: {
      request: (request) =>
        new Promise<ChildApprovalOutcome>((resolve) => {
          requests.push({ ...request, answer: resolve });
        }),
    },
  };
}

export interface RunningTurn {
  readonly events: ExternalTurnEvent[];
  readonly approvals: Approvals;
  readonly controller: AbortController;
  /** Resolves when the iterator ends, with what it threw. */
  readonly ended: Promise<unknown>;
  /** Whether the iterator has ended. */
  readonly settled: () => boolean;
}

export function runTurn(
  runner: ExternalRunner,
  input: {
    readonly state?: JSONValue;
    readonly message?: string;
    readonly detaching?: AbortSignal;
  } = {},
): RunningTurn {
  const events: ExternalTurnEvent[] = [];
  const approvals = createApprovals();
  const controller = new AbortController();
  const turnInput: ExternalTurnInput = {
    runId: 'run-1',
    message: input.message ?? promptCanary,
    history: undefined as unknown as ExternalTurnInput['history'],
    state: input.state,
    approvals: approvals.gate,
    claimInput: async () => [],
    signal: controller.signal,
    detaching: input.detaching,
  };
  let done = false;
  const ended = (async () => {
    try {
      for await (const event of runner.runTurn(turnInput)) events.push(event);
    } catch (error) {
      return error;
    } finally {
      done = true;
    }
    return undefined;
  })();
  return { events, approvals, controller, ended, settled: () => done };
}

export interface Scenario {
  readonly host: ClaudeHost;
  readonly claude: FakeClaude;
  readonly directories: Directories;
  readonly runner: ExternalRunner;
}

export function createScenario(options: Partial<ClaudeRunnerOptions> = {}): Scenario {
  const host = createClaudeHost();
  const claude = createFakeClaude();
  const directories = createDirectories();
  const runner = createClaudeRunner({
    binding: host.binding(),
    query: claude.query,
    model: 'claude-test',
    directory: directories.directory,
    stateDirectory: directories.stateDirectory,
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'],
    ...options,
  });
  return { host, claude, directories, runner };
}

/** The session of a turn, once its prompt has been sent. */
export async function prompted(claude: FakeClaude, index = 0): Promise<FakeSession> {
  await waitUntil(() => (claude.sessions[index]?.prompts.length ?? 0) === 1, {
    message: 'the prompt',
  });
  return claude.sessions[index]!;
}
