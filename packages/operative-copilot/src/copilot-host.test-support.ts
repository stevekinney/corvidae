/**
 * The host a test plays: real admission over records the test changes, and a failure recorder that
 * spends a selection only on `reauthorize` and `account-changed`.
 */

import { mkdtempSync, realpathSync } from 'node:fs';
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
  ExternalRunner,
  ExternalTurnEvent,
  ExternalTurnInput,
  JSONValue,
} from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';

import type { CopilotHostTool } from './copilot-client';
import {
  createCopilotConnectionBinding,
  type CopilotConnectionBinding,
  type CopilotConnectionBindingOptions,
} from './copilot-connection-binding';
import { createCopilotRunner } from './copilot-runner';
import {
  createFakeCopilot,
  login,
  type FakeCopilot,
  type FakeSession,
} from './fake-copilot.test-support';

export const tokenCanary = 'gho_canary-token';
export const promptCanary = 'canary-prompt-text';

export function createStateDirectory(): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), 'operative-copilot-')));
}

export interface CopilotHost {
  readonly connection: () => ModelConnection;
  readonly bindingOptions: (fake: FakeCopilot) => CopilotConnectionBindingOptions;
  readonly binding: (fake: FakeCopilot) => CopilotConnectionBinding;
  readonly bindingFor: (
    fake: FakeCopilot,
    overrides: Partial<CopilotConnectionBindingOptions>,
  ) => CopilotConnectionBinding;
  readonly reports: DispatchFailureReport[];
  revoke(): void;
  restore(): void;
  /** A new revision with a new token, on the same selection. */
  replaceToken(token: string | null): void;
  /** The stored token changes with no new revision. */
  swapToken(token: string | null): void;
  advanceEpoch(): void;
  /** Holds the next credential read until the test releases it. */
  holdCredential(): { readonly reached: Promise<void>; release(): void };
}

export function createCopilotHost(
  overrides: Parameters<typeof exampleConnection>[0] = {},
  token: string = tokenCanary,
  snapshot: Partial<Parameters<typeof exampleAdmissionSnapshot>[1]> = {},
): CopilotHost {
  let connection = exampleConnection({
    purpose: 'agent-harness',
    runtime: 'local',
    auth: 'plan',
    billing: 'plan',
    ...overrides,
  });
  let member = true;
  let stored: string | null = token;
  let epoch = 1;
  let blockedThrough = 0;
  let credentialHold: (() => Promise<void>) | undefined;
  const stateDirectory = createStateDirectory();
  const reports: DispatchFailureReport[] = [];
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
          ...snapshot,
        }),
    },
    failures: {
      recordFailure: async (report) => {
        reports.push(report);
        if (report.code === 'reauthorize' || report.code === 'account-changed') blockedThrough = 1;
      },
    },
    readCredential: async () => {
      const wait = credentialHold;
      credentialHold = undefined;
      await wait?.();
      return stored;
    },
  });
  const bindingOptions = (fake: FakeCopilot): CopilotConnectionBindingOptions => ({
    admission,
    connection,
    request: exampleAdmissionRequest(connection),
    account: login,
    readEpoch: async () => epoch,
    createClient: fake.createClient,
    stateDirectory,
  });
  return {
    connection: () => connection,
    bindingOptions,
    binding: (fake) => createCopilotConnectionBinding(bindingOptions(fake)),
    bindingFor: (fake, changed) =>
      createCopilotConnectionBinding({ ...bindingOptions(fake), ...changed }),
    reports,
    revoke: () => {
      member = false;
      publish();
    },
    restore: () => {
      member = true;
      publish();
    },
    replaceToken: (next) => {
      stored = next;
      connection = { ...connection, revision: connection.revision + 1 };
      publish();
    },
    swapToken: (next) => {
      stored = next;
    },
    advanceEpoch: () => {
      epoch += 1;
    },
    holdCredential: () => {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      credentialHold = () => {
        reached.resolve();
        return released.promise;
      };
      return { reached: reached.promise, release: () => released.resolve() };
    },
  };
}

type Request = Omit<ChildApprovalRequest, 'parentRunId' | 'childRunId'> & {
  answer(outcome: ChildApprovalOutcome): void;
};

export function runTurn(
  runner: ExternalRunner,
  input: { readonly state?: JSONValue; readonly detaching?: AbortSignal } = {},
) {
  const events: ExternalTurnEvent[] = [];
  const requests: Request[] = [];
  const controller = new AbortController();
  const turnInput: ExternalTurnInput = {
    runId: 'run-1',
    message: promptCanary,
    history: undefined as unknown as ExternalTurnInput['history'],
    state: input.state,
    approvals: {
      request: (request) =>
        new Promise<ChildApprovalOutcome>((resolve) => {
          requests.push({ ...request, answer: resolve });
        }),
    },
    claimInput: async () => [],
    signal: controller.signal,
    detaching: input.detaching,
  };
  const ended = (async (): Promise<unknown> => {
    try {
      for await (const event of runner.runTurn(turnInput)) events.push(event);
    } catch (error) {
      return error;
    }
    return undefined;
  })();
  return { events, requests, controller, ended };
}

interface Scenario {
  readonly host: CopilotHost;
  readonly copilot: FakeCopilot;
  readonly runner: ExternalRunner;
  /** Every input a tool ran with. */
  readonly executed: unknown[];
}

export function createScenario(options: { readonly tool?: CopilotHostTool['execute'] } = {}) {
  const host = createCopilotHost();
  const copilot = createFakeCopilot();
  const executed: unknown[] = [];
  const runner = createCopilotRunner({
    binding: host.binding(copilot),
    model: 'gpt-test',
    tools: [
      {
        name: 'lookup',
        description: 'Looks a thing up',
        parameters: { type: 'object' },
        execute:
          options.tool ??
          (async (input) => {
            executed.push(input);
            return { found: true };
          }),
      },
    ],
  });
  return { host, copilot, runner, executed } satisfies Scenario;
}

/** The session of a client, once its prompt has been sent. */
export async function prompted(copilot: FakeCopilot, index = 0): Promise<FakeSession> {
  await waitUntil(() => (copilot.clients[index]?.sessions[0]?.prompts.length ?? 0) === 1, {
    message: 'the prompt',
  });
  return copilot.clients[index]!.sessions[0]!;
}
