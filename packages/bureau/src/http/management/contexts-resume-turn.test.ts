/**
 * COR-2437 — `bureau.contexts.resumeturn` answers each refusal of the Bureau's as a `Conflict` with
 * its reason, a run the context does not have as `NotFound`, and another owner's context exactly
 * as a missing one, whatever run it names. A turn that goes on is `session-resume.test.ts`'s and
 * `workspace-context-privacy.test.ts`'s.
 */
import { createAgent, createExternalAgent } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { createOperationHandler, unauthenticatedLocalAuthContext } from '@lostgradient/backchannel';
import { describe, expect, it } from 'bun:test';

import { BureauShuttingDownError } from '../../bureau-errors.ts';
import { createControlledRunner } from '../../external-runner.test-support';
import {
  SessionResumeRefusedError,
  type SessionResumeRefusalReason,
} from '../../session-resume.ts';
import { waitForCondition, waitForTaskState } from '../../test';
import { buildBureauHandlerHost, BUREAU_HANDLER_OPERATIONS } from '../create-bureau-handler.ts';
import { bureauFaultPolicy } from '../bureau-fault-policy.ts';
import {
  openBureau,
  type OpenedBureau,
  OWNER,
  rpc,
  type RpcBody,
} from './management-fixtures.test-support.ts';

const agent = createAgent({
  name: 'agent',
  generate: async () => ({ content: 'the answer', toolCalls: [] }),
});

async function withBureau<T>(body: (opened: OpenedBureau) => Promise<T>): Promise<T> {
  const opened = await openBureau({ agents: { agent } });
  try {
    return await body(opened);
  } finally {
    await opened.dispose();
  }
}

/** A finished turn of `principal`'s, once its record has settled. */
async function finishedTurn(opened: OpenedBureau, principal: string = OWNER.alice) {
  const run = await opened.bureau.tasks.start('agent', 'go', { principal });
  await waitForTaskState(opened.bureau, run.id);
  await waitForCondition(async () => {
    const record = await opened.bureau.internals.taskRegistry.record(run.id);
    return record?.settled !== undefined;
  }, 'the run has ended');
  return run;
}

const resumeCall = (
  opened: OpenedBureau,
  contextId: string,
  key: string,
  params: Record<string, unknown> = {},
): Promise<RpcBody> =>
  rpc(
    opened.handler,
    'bureau.contexts.resumeturn',
    { contextId, commandId: 'resume-1', runId: 'unset', ...params },
    key,
  );

describe('bureau.contexts.resumeturn', () => {
  it('answers the owner the Bureau’s reason, and changes nothing', async () => {
    await withBureau(async (opened) => {
      const run = await finishedTurn(opened);
      const before = await opened.bureau.contexts.get(run.contextId);

      const body = await resumeCall(opened, run.contextId, 'alice-key', { runId: run.id });
      const unknown = await resumeCall(opened, run.contextId, 'alice-key', {
        runId: 'no-such-run',
      });

      expect(body.error?.data).toMatchObject({ weftCode: 'Conflict', reason: 'turn-finished' });
      expect(unknown.error?.data).toMatchObject({
        weftCode: 'NotFound',
        resource: 'run',
        identifier: 'no-such-run',
      });
      expect(await opened.bureau.contexts.get(run.contextId)).toEqual(before);
    });
  });

  it('answers another owner’s context and a missing one as the same not found, whatever the run', async () => {
    await withBureau(async (opened) => {
      const run = await finishedTurn(opened);

      const real = await resumeCall(opened, run.contextId, 'bob-key', { runId: run.id });
      const random = await resumeCall(opened, run.contextId, 'bob-key', { runId: 'no-such-run' });
      const missing = await resumeCall(opened, 'no-such-context', 'alice-key', { runId: run.id });

      for (const body of [real, random, missing]) {
        expect(body.error?.data).toMatchObject({ weftCode: 'NotFound', resource: 'context' });
      }
      expect(real.error).toEqual(random.error);
    });
  });

  // COR-2437 review: resume is owner only. The continuation runs as the owner's chat, so an
  // operator, whatever scopes it holds, is answered as for a missing context and starts nothing.
  it('answers an operator holding read and write exactly as for a missing context', async () => {
    await withBureau(async (opened) => {
      const run = await finishedTurn(opened);

      const operator = await resumeCall(opened, run.contextId, 'operator-key', { runId: run.id });
      const missing = await resumeCall(opened, 'no-such-context', 'operator-key', {
        runId: run.id,
      });

      expect(operator.error?.data).toMatchObject({ weftCode: 'NotFound', resource: 'context' });
      expect(operator.error?.data).toMatchObject({
        weftCode: missing.error?.data?.['weftCode'],
        resource: missing.error?.data?.['resource'],
      });
    });
  });

  it('refuses a request without a command or a run, or with a key it does not declare', async () => {
    await withBureau(async (opened) => {
      const run = await finishedTurn(opened);

      for (const params of [
        { commandId: '', runId: run.id },
        { runId: '' },
        { runId: undefined },
        { runId: run.id, owner: 'someone-else' },
      ]) {
        const body = await resumeCall(opened, run.contextId, 'alice-key', params);
        expect(body.error?.data).toMatchObject({ weftCode: 'InvalidParams' });
      }
    });
  });
});

/**
 * COR-3702 — a Retry of a failed turn through the real operation, where the chat's agent is not one
 * Bureau runs, or is gone. The page decides from this answer whether it sends the message again, so
 * it is the wire's own and never one written by hand.
 */
describe('bureau.contexts.resumeturn on a chat whose agent it cannot run', () => {
  const failing = createAgent({
    name: 'helper',
    generate: async () => {
      throw new Error('the model failed');
    },
  });
  const external = () => {
    const { runner, turns } = createControlledRunner('controlled');
    return { agent: createExternalAgent({ name: 'helper', runner }), turns };
  };

  async function recordedFailure(opened: OpenedBureau, contextId: string): Promise<void> {
    await waitForCondition(async () => {
      const session = await opened.bureau.contexts.get(contextId);
      return session?.metadata['lastRunStatus'] === 'error';
    }, 'the chat records the failure');
  }
  /** A turn of the external agent that failed, on a Bureau of its own. */
  async function failedExternalTurn() {
    const { agent: helper, turns } = external();
    const opened = await openBureau({ agents: { helper } });
    try {
      const run = await opened.bureau.tasks.start('helper', 'go', { principal: OWNER.alice });
      await waitForCondition(() => turns.length === 1, 'the runner has the turn');
      turns[0]!.fail(new Error('the runner failed'));
      await recordedFailure(opened, run.contextId);
      return { opened, run, turns };
    } catch (error) {
      await opened.dispose();
      throw error;
    }
  }
  /** A turn that failed in one Bureau, asked about in another on its store that has `agents`. */
  async function askedElsewhere(agents: Parameters<typeof openBureau>[0]) {
    const storage = new MemoryStorage();
    const before = await openBureau({ agents: { helper: failing }, storage });
    const after = await openBureau({ ...agents, storage });
    try {
      const run = await before.bureau.tasks.start('helper', 'go', { principal: OWNER.alice });
      await recordedFailure(before, run.contextId);
      const stored = await after.bureau.contexts.get(run.contextId);
      const body = await resumeCall(after, run.contextId, 'alice-key', { runId: run.id });
      expect(await after.bureau.contexts.get(run.contextId)).toEqual(stored);
      return body;
    } finally {
      await after.dispose();
      await before.dispose();
    }
  }

  it('answers UnsupportedCapability for an external agent, and gives its runner no turn', async () => {
    const { opened, run, turns } = await failedExternalTurn();
    try {
      const body = await resumeCall(opened, run.contextId, 'alice-key', { runId: run.id });

      // The chat page tells this fault from every other by its code, and its own tests repeat it.
      expect(body.error?.data).toMatchObject({
        weftCode: 'UnsupportedCapability',
        httpStatus: 501,
        capability: 'resume-turn',
      });
      expect(turns).toHaveLength(1);
    } finally {
      await opened.dispose();
    }
  });

  it('answers a tab that names an earlier run not-latest-turn, so it sends nothing', async () => {
    const { opened, run, turns } = await failedExternalTurn();
    try {
      await opened.bureau.tasks.start('helper', 'go', {
        principal: OWNER.alice,
        contextId: run.contextId,
      });
      await waitForCondition(() => turns.length === 2, 'the runner has the other tab’s turn');

      const body = await resumeCall(opened, run.contextId, 'alice-key', { runId: run.id });

      expect(body.error?.data).toMatchObject({ weftCode: 'Conflict', reason: 'not-latest-turn' });
      turns[1]!.finish();
    } finally {
      await opened.dispose();
    }
  });

  it('answers UnsupportedCapability when the agent became external after the run failed', async () => {
    const { agent: helper, turns } = external();

    const body = await askedElsewhere({ agents: { helper } });

    expect(body.error?.data).toMatchObject({ weftCode: 'UnsupportedCapability' });
    expect(turns).toHaveLength(0);
  });

  it.each(['this Bureau', 'another Bureau on its store'])(
    'names the agent, not the chat, when %s disabled the agent',
    async (by) => {
      const storage = new MemoryStorage();
      const open = () => openBureau({ agents: { helper: failing }, storage });
      const opened = await open();
      const other = await open();
      try {
        const run = await opened.bureau.tasks.start('helper', 'go', { principal: OWNER.alice });
        await recordedFailure(opened, run.contextId);
        const disabler = by === 'this Bureau' ? opened : other;
        await disabler.bureau.agents.disable('helper', { disabledBy: 'operator' });

        const body = await resumeCall(opened, run.contextId, 'alice-key', { runId: run.id });

        expect(body.error?.data).toMatchObject({
          weftCode: 'NotFound',
          resource: 'agent',
          identifier: 'helper',
        });
      } finally {
        await other.dispose();
        await opened.dispose();
      }
    },
  );

  it('names the agent, not the chat, when the agent was deleted', async () => {
    const body = await askedElsewhere({});

    expect(body.error?.data).toMatchObject({
      weftCode: 'NotFound',
      resource: 'agent',
      identifier: 'helper',
    });
  });
});

describe('bureau.contexts.resumeturn refusals', () => {
  it.each([
    'not-latest-turn',
    'turn-running',
    'turn-awaiting-person',
    'turn-recovering',
    'turn-finished',
    'run-not-resumable',
    'turn-interrupted-call',
    'follow-up-delivered',
    'follow-ups-queued',
    'nothing-to-resume',
    'command-conflict',
  ] satisfies SessionResumeRefusalReason[])(
    'answers %s as a Conflict with that reason',
    async (reason) => {
      await withBureau(async (opened) => {
        const run = await finishedTurn(opened, 'anonymous:local');
        const host = buildBureauHandlerHost(opened.bureau, []);
        const handler = createOperationHandler({
          operations: BUREAU_HANDLER_OPERATIONS,
          host: {
            ...host,
            contexts: {
              get: opened.bureau.contexts.get,
              internals: { sessionStore: opened.bureau.internals.sessionStore },
              resumeTurn: async () => {
                throw new SessionResumeRefusedError(reason, 'refused');
              },
            } as never,
          },
          authenticate: async () => ({
            method: 'unauthenticated-local' as const,
            principal: unauthenticatedLocalAuthContext().principal!,
          }),
          publicPaths: [],
          faultPolicy: bureauFaultPolicy,
        });

        const response = await handler(
          new Request('http://localhost/jsonrpc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'bureau.contexts.resumeturn',
              params: { contextId: run.contextId, commandId: 'c', runId: 'r' },
            }),
          }),
        );
        const body = (await response.json()) as RpcBody;

        expect(body.error?.data).toMatchObject({ weftCode: 'Conflict', reason });
      });
    },
  );

  it('answers a shutting-down Bureau as Unavailable', async () => {
    await withBureau(async (opened) => {
      const run = await finishedTurn(opened, 'anonymous:local');
      const host = buildBureauHandlerHost(opened.bureau, []);
      const handler = createOperationHandler({
        operations: BUREAU_HANDLER_OPERATIONS,
        host: {
          ...host,
          contexts: {
            get: opened.bureau.contexts.get,
            internals: { sessionStore: opened.bureau.internals.sessionStore },
            resumeTurn: async () => {
              throw new BureauShuttingDownError(
                'Cannot resume a turn: Bureau is shutting down.',
                '2026-11-18T00:00:00.000Z',
              );
            },
          } as never,
        },
        authenticate: async () => ({
          method: 'unauthenticated-local' as const,
          principal: unauthenticatedLocalAuthContext().principal!,
        }),
        publicPaths: [],
        faultPolicy: bureauFaultPolicy,
      });
      const response = await handler(
        new Request('http://localhost/jsonrpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'bureau.contexts.resumeturn',
            params: { contextId: run.contextId, commandId: 'c', runId: 'r' },
          }),
        }),
      );
      const body = (await response.json()) as RpcBody;

      expect(body.error?.data).toMatchObject({ weftCode: 'Unavailable', reason: 'shutting-down' });
    });
  });
});
