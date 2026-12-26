/**
 * The shared provider suite over an adapter around the runner and the binding: the suite's wire
 * answered as the runtime's own events, so admission runs for real.
 */

import { describe, expect, it } from 'bun:test';

import { classifyProviderFailure, createProviderAdmission } from '@lostgradient/model-connections';
import {
  createFakeAuthority,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleSelection,
  runProviderConformance,
  type AdapterContext,
  type AdapterEvent,
  type AdapterFactory,
  type ProviderWire,
  type WireEvent,
} from '@lostgradient/model-connections/testing';
import type { JSONValue } from '@lostgradient/operative';

import { createCopilotConnectionBinding } from './copilot-connection-binding';
import { createStateDirectory } from './copilot-host.test-support';
import { createCopilotRunner } from './copilot-runner';
import { CopilotConnectionRefusedError } from './errors';
import { copilotEvents, createFakeCopilot, type FakeCopilot } from './fake-copilot.test-support';

const errorTypes = {
  transient: 'rate_limit',
  'quota-exhausted': 'quota',
  reauthorize: 'authentication',
} as const;

type Served = Extract<WireEvent, { type: 'end' }>;

const stateDirectory = createStateDirectory();

/** A runtime whose model is the suite's wire, signed in as `account`. */
function runtimeOver(
  wire: ProviderWire,
  account: string,
  billing: 'plan',
  served: (end: Served) => void,
): FakeCopilot {
  const fake = createFakeCopilot();
  fake.status = async () => ({ isAuthenticated: true, login: account });
  const create = fake.createClient;
  fake.createClient = (options) => {
    const client = create(options);
    const record = fake.clients.at(-1)!;
    const stopping = new AbortController();
    record.signal = stopping.signal;
    const forceStop = client.forceStop.bind(client);
    client.forceStop = () => {
      stopping.abort();
      return forceStop();
    };
    return client;
  };
  fake.onPrompt = (session, record) => {
    void (async () => {
      const texts: string[] = [];
      try {
        const call = {
          credential: record.options.github.token,
          billing,
          input: session.prompts[0]!,
          signal: record.signal!,
        };
        for await (const event of wire.stream(call)) {
          if (event.type === 'text') {
            texts.push(event.text);
            session.emit(copilotEvents.delta(event.text));
          } else if (event.type === 'end') served(event);
          else return;
        }
      } catch (error) {
        const code = classifyProviderFailure(error) as keyof typeof errorTypes;
        // The provider's words, which can repeat the token, as the runtime would carry them.
        session.emit(copilotEvents.error(errorTypes[code] ?? 'unknown', (error as Error).message));
        return;
      }
      session.emit(copilotEvents.message(texts.join(' ')));
      session.emit(copilotEvents.idle());
    })();
  };
  return fake;
}

const adapter: AdapterFactory = (wire) => ({
  abilities: {
    modes: ['subscription'],
    purposes: ['agent-harness'],
    discovery: true,
    liveQuota: false,
    cancellation: true,
  },
  // Discovery hands the adapter no admission, so it is made here over the descriptor it is given.
  async discover({ connection, accountId }) {
    const authority = createFakeAuthority({});
    authority.set(connection.id, {
      memberOfWorkspace: true,
      grantedOrganizations: [],
      connection,
    });
    const admission = createProviderAdmission({
      authority: authority.port,
      admission: {
        lookup: async () =>
          exampleAdmissionSnapshot(connection, {
            selection: exampleSelection(connection),
            blockedThroughGeneration: 0,
          }),
      },
      failures: { recordFailure: async () => undefined },
      readCredential: async () => 'gho_discovery',
    });
    const fake = createFakeCopilot();
    fake.status = async () => ({ isAuthenticated: true, login: accountId });
    fake.models = async () => {
      const answer = (await wire.discover({ accountId })) as {
        readonly models: readonly { readonly id: string }[];
      };
      return answer.models.map((model) => ({ id: model.id }));
    };
    const binding = createCopilotConnectionBinding({
      admission,
      connection,
      request: exampleAdmissionRequest(connection),
      account: accountId,
      readEpoch: async () => 1,
      createClient: fake.createClient,
      stateDirectory,
    });
    return binding.listModels();
  },
  async *harness(context: AdapterContext, { task, steps }): AsyncGenerator<AdapterEvent> {
    let served: Served | undefined;
    let state: JSONValue | undefined;
    for (let step = 0; step < steps; step += 1) {
      const account = context.connection.id;
      const fake = runtimeOver(wire, account, 'plan', (end) => (served = end));
      let runner;
      try {
        runner = createCopilotRunner({
          binding: createCopilotConnectionBinding({
            admission: context.admission,
            connection: context.connection,
            request: context.request,
            account,
            readEpoch: async () => 1,
            createClient: fake.createClient,
            stateDirectory,
          }),
          model: 'gpt-test',
          tools: [
            { name: 'noop', description: 'Nothing', parameters: {}, execute: async () => null },
          ],
        });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        yield { type: 'terminal', outcome: 'unavailable', reason: 'unsupported-mode' };
        return;
      }
      try {
        for await (const event of runner.runTurn({
          runId: `run-${step}`,
          message: task,
          history: undefined as never,
          state,
          approvals: { request: async () => 'deny' },
          claimInput: async () => [],
          signal: context.signal,
        })) {
          if (event.type === 'text-delta') yield { type: 'text', text: event.delta };
          if (event.type === 'state') state = event.state;
        }
      } catch (error) {
        if (!(error instanceof CopilotConnectionRefusedError)) throw error;
        yield error.failure === undefined
          ? { type: 'terminal', outcome: 'unavailable', reason: error.reason as 'not-a-member' }
          : { type: 'terminal', outcome: 'failed', failure: error.failure };
        return;
      }
      if (context.signal.aborted) {
        yield { type: 'terminal', outcome: 'cancelled' };
        return;
      }
    }
    yield {
      type: 'terminal',
      outcome: 'completed',
      accountId: served!.accountId,
      billing: served!.billing,
    };
  },
});

describe('provider conformance', () => {
  it('passes for the subscription mode of an agent harness', async () => {
    const report = await runProviderConformance(adapter, {
      runtime: 'local',
      secretPrefix: 'gho_',
    });
    expect(report.failed).toEqual([]);
    const passed = report.decisions
      .filter((decision) => decision.status === 'pass')
      .map((decision) => decision.caseId.replace('harness/subscription/', ''))
      .filter((id) => !id.includes('/'));
    expect(passed).toEqual([
      'credential-pending',
      'dispatch',
      'failure-once',
      'secret-leak',
      'cancellation',
      'revocation-before-dispatch',
      'revocation-mid-stream',
      'account-change-mid-stream',
      'payer-stability',
      'rebind',
      'discovery-catalog',
      'discovery-quota-absent',
      'discovery-account',
    ]);
  });
});
