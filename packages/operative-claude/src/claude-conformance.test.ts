/**
 * The shared provider suite over an adapter around the runner: the suite's wire answered as the
 * SDK's own messages, so admission, the binding and the runner all run for real.
 */

import { describe, expect, it } from 'bun:test';

import { classifyProviderFailure } from '@lostgradient/model-connections';
import {
  runProviderConformance,
  type AdapterContext,
  type AdapterEvent,
  type AdapterFactory,
  type ProviderWire,
  type WireEvent,
} from '@lostgradient/model-connections/testing';
import type { JSONValue } from '@lostgradient/operative';

import { createClaudeConnectionBinding } from './claude-connection-binding';
import { createDirectories } from './claude-host.test-support';
import type { ClaudeQuery } from './claude-query';
import { createClaudeRunner } from './claude-runner';
import { ClaudeConnectionRefusedError } from './errors';
import { claudeMessages, expectedInitialization } from './fake-claude.test-support';

const sdkErrors = {
  transient: 'server_error',
  'quota-exhausted': 'billing_error',
  reauthorize: 'authentication_failed',
} as const;

type Served = Extract<WireEvent, { type: 'end' }>;

/** A `query` whose model is the suite's wire. */
function queryOver(wire: ProviderWire, served: (end: Served) => void): ClaudeQuery {
  return ({ prompt, options }) => {
    const abort = options['abortController'] as AbortController;
    const key = (options['env'] as Record<string, string>)['ANTHROPIC_API_KEY'];
    return {
      initializationResult: async () => expectedInitialization,
      close: () => undefined,
      async *[Symbol.asyncIterator]() {
        for await (const message of prompt) {
          const input = (message as { message: { content: string } }).message.content;
          const texts: string[] = [];
          try {
            const call = {
              credential: key,
              billing: 'api-key',
              input,
              signal: abort.signal,
            } as const;
            for await (const event of wire.stream(call)) {
              if (event.type === 'text') {
                texts.push(event.text);
                yield claudeMessages.delta(event.text);
              } else if (event.type === 'end') served(event);
              else return;
            }
          } catch (error) {
            const code = classifyProviderFailure(error) as keyof typeof sdkErrors;
            // The provider's words, which can repeat the key, as the SDK would carry them.
            yield claudeMessages.failed(sdkErrors[code] ?? 'unknown', (error as Error).message);
            return;
          }
          yield claudeMessages.assistant({ type: 'text', text: texts.join(' ') });
          yield claudeMessages.success();
          return;
        }
      },
    };
  };
}

const directories = createDirectories();

const adapter: AdapterFactory = (wire) => ({
  abilities: {
    modes: ['api'],
    purposes: ['agent-harness'],
    discovery: false,
    liveQuota: false,
    cancellation: true,
  },
  async *harness(context: AdapterContext, { task, steps }): AsyncGenerator<AdapterEvent> {
    let served: Served | undefined;
    let state: JSONValue | undefined;
    for (let step = 0; step < steps; step += 1) {
      let runner;
      try {
        const binding = createClaudeConnectionBinding({
          admission: context.admission,
          connection: context.connection,
          request: context.request,
          account: context.connection.id,
          readEpoch: async () => 1,
        });
        runner = createClaudeRunner({
          binding,
          query: queryOver(wire, (end) => (served = end)),
          model: 'claude-test',
          directory: directories.directory,
          stateDirectory: directories.stateDirectory,
          tools: ['Read'],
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
        if (!(error instanceof ClaudeConnectionRefusedError)) throw error;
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
  it('passes for the api mode of an agent harness', async () => {
    const report = await runProviderConformance(adapter, {
      runtime: 'local',
      secretPrefix: 'sk-ant-api',
    });
    expect(report.failed).toEqual([]);
    const passed = report.decisions
      .filter((decision) => decision.status === 'pass')
      .map((decision) => decision.caseId.replace('harness/api/', ''));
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
    ]);
  });
});
