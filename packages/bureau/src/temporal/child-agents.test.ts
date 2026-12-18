import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { extendToolbox } from '../toolbox-additions';
import {
  checkChildAgentOptions,
  createDeferredChildTools,
  isChildRunTool,
  prepareChildAgent,
  releaseChildAgent,
  type TemporalChildAgentOptions,
  type TemporalDelegationLedger,
} from './child-agents';
import type { ChildPreparation, ChildPreparationRequest } from './contract';

const signal = new AbortController().signal;
const definition = { revision: 'child-r1', maximumSteps: 2 } as const;
const ROOT = 'bureau-root@run-root';

function options(
  limits: TemporalChildAgentOptions['rootAuthority'],
  ledger: TemporalDelegationLedger = textValueStore(new MemoryStorage()),
): TemporalChildAgentOptions & { readonly ledger: TemporalDelegationLedger } {
  return {
    resolveAgent: ({ agentName }) => (agentName === 'helper' ? definition : undefined),
    ...(limits === undefined ? {} : { rootAuthority: limits }),
    ledger,
    audit: async () => {},
  };
}

/** The `ordinal`th dispatch of the root's first step, or of the Run `overrides` names. */
function request(
  ordinal: number,
  overrides: Partial<ChildPreparationRequest> = {},
): ChildPreparationRequest {
  return {
    scope: 'scope',
    principal: 'owner',
    parentRunId: ROOT,
    parentAgentName: 'parent',
    agentName: 'helper',
    step: 1,
    ordinal,
    tree: ROOT,
    level: 0,
    ancestors: [ROOT],
    ...overrides,
  };
}

/** The Workflow ID a preparation named its child. */
function childOf(preparation: ChildPreparation): string {
  if (preparation.status !== 'prepared') throw new Error(`Not prepared: ${preparation.reason}`);
  return preparation.childWorkflowId;
}

function release(ledger: TemporalDelegationLedger, childWorkflowId: string) {
  return releaseChildAgent(
    { scope: 'scope', principal: 'owner', tree: ROOT, childWorkflowId },
    ledger,
  );
}

describe('prepareChildAgent', () => {
  it("refuses an agent the Worker cannot pin with Weft's unknown-agent answer", async () => {
    expect(
      await prepareChildAgent(request(0, { agentName: 'nobody' }), options({ levels: 1 }), signal),
    ).toEqual({ status: 'rejected', code: 'unknown-agent', reason: 'Unknown agent "nobody"' });
  });

  it("refuses a dispatch at the last level as Weft's grant does", async () => {
    const child = 'bureau-child@run-child';
    expect(
      await prepareChildAgent(
        request(0, { parentRunId: child, level: 1, ancestors: [child, ROOT] }),
        options({ levels: 1 }),
        signal,
      ),
    ).toEqual({
      status: 'rejected',
      code: 'depth-exhausted',
      reason: `grant delegation:${child} authorizes no further delegation`,
    });
  });

  it('names a child by its parent, step and ordinal, in the form of a driver run ID', async () => {
    const limited = options(undefined);
    const first = childOf(await prepareChildAgent(request(0), limited, signal));
    expect(first).toMatch(/^bureau-[0-9a-f]{64}$/);
    expect(childOf(await prepareChildAgent(request(0), limited, signal))).toBe(first);
    expect(childOf(await prepareChildAgent(request(1), limited, signal))).not.toBe(first);
    expect(childOf(await prepareChildAgent(request(0, { step: 2 }), limited, signal))).not.toBe(
      first,
    );
  });

  it('counts concurrent children per parent, gives a slot back on release, and retries idempotently', async () => {
    const limited = options({ levels: 3, budget: { concurrentChildren: 1 } });
    const first = await prepareChildAgent(request(0), limited, signal);
    expect(first).toMatchObject({ status: 'prepared', reserved: true, definition });
    // A retry of the same child answers the slot it holds and counts nothing more.
    expect(await prepareChildAgent(request(0), limited, signal)).toMatchObject({
      status: 'prepared',
      reserved: true,
    });
    expect(await prepareChildAgent(request(1), limited, signal)).toEqual({
      status: 'rejected',
      code: 'budget-exhausted',
      reason: `grant delegation:root:${ROOT} has no concurrentChildren budget left`,
    });
    await release(limited.ledger, childOf(first));
    expect(await prepareChildAgent(request(1), limited, signal)).toMatchObject({
      status: 'prepared',
      reserved: true,
    });
  });

  it("counts every descendant against each ancestor's total, across the tree, and never gives one back", async () => {
    const limited = options({ levels: 3, budget: { totalDescendants: 2 } });
    const first = childOf(await prepareChildAgent(request(0), limited, signal));
    const child = `${first}@run-first`;
    // The child's own dispatch counts against the root too.
    expect(
      await prepareChildAgent(
        request(0, { parentRunId: child, level: 1, ancestors: [child, ROOT] }),
        limited,
        signal,
      ),
    ).toMatchObject({ status: 'prepared' });
    await release(limited.ledger, first);
    expect(await prepareChildAgent(request(1), limited, signal)).toEqual({
      status: 'rejected',
      code: 'budget-exhausted',
      reason: `grant delegation:root:${ROOT} has no totalDescendants budget left`,
    });
  });

  it('admits at most the budget when two Workers reserve for one tree at once', async () => {
    const backing = textValueStore(new MemoryStorage());
    // Both reservations read the tree before either writes, as two Workers can.
    const reads = Promise.withResolvers<void>();
    let pending = 2;
    const ledger: TemporalDelegationLedger = {
      get: async (key) => {
        const value = await backing.get(key);
        if (pending > 0) {
          pending -= 1;
          if (pending === 0) reads.resolve();
          await reads.promise;
        }
        return value;
      },
      conditionalBatch: (conditions, operations) =>
        backing.conditionalBatch(conditions, operations),
    };
    const limited = options({ levels: 3, budget: { concurrentChildren: 1 } }, ledger);
    const outcomes = await Promise.all([
      prepareChildAgent(request(0), limited, signal),
      prepareChildAgent(request(1), limited, signal),
    ]);
    expect(outcomes.map((outcome) => outcome.status).toSorted()).toEqual(['prepared', 'rejected']);
  });

  it("gives an earlier attempt's slot back when a retry refuses the dispatch", async () => {
    let pinned = true;
    const limited: TemporalChildAgentOptions = {
      ...options({ levels: 3, budget: { concurrentChildren: 1 } }),
      resolveAgent: () => (pinned ? definition : undefined),
    };
    // The first attempt reserves the child's slot, and its result is lost.
    expect(await prepareChildAgent(request(0), limited, signal)).toMatchObject({
      status: 'prepared',
      reserved: true,
    });
    // The retry finds the catalog changed, and refuses.
    pinned = false;
    expect(await prepareChildAgent(request(0), limited, signal)).toEqual({
      status: 'rejected',
      code: 'unknown-agent',
      reason: 'Unknown agent "helper"',
    });
    // The refused child holds no slot, so the parent's next child is admitted.
    pinned = true;
    expect(await prepareChildAgent(request(1), limited, signal)).toMatchObject({
      status: 'prepared',
      reserved: true,
    });
  });

  it("answers an earlier attempt's slot when a retry runs where no budget applies", async () => {
    const ledger = textValueStore(new MemoryStorage());
    const budgeted = options({ levels: 3, budget: { concurrentChildren: 1 } }, ledger);
    // The first attempt reserves the child's slot, and its result is lost.
    const first = await prepareChildAgent(request(0), budgeted, signal);
    expect(first).toMatchObject({ status: 'prepared', reserved: true });
    // Each retry runs on a Worker that applies no budget, over the same ledger: it answers the
    // slot the child holds, so the Run's release gives it back.
    for (const unlimited of [options(undefined, ledger), options({ levels: 3 }, ledger)]) {
      expect(await prepareChildAgent(request(0), unlimited, signal)).toMatchObject({
        status: 'prepared',
        reserved: true,
        childWorkflowId: childOf(first),
      });
    }
    await release(ledger, childOf(first));
    // Released, the slot admits the parent's next child.
    expect(await prepareChildAgent(request(1), budgeted, signal)).toMatchObject({
      status: 'prepared',
      reserved: true,
    });
  });

  it('applies no limit when the Worker sets none, as a Weft Bureau without delegation', async () => {
    expect(
      await prepareChildAgent(request(0, { level: 9 }), options(undefined), signal),
    ).toMatchObject({ status: 'prepared', reserved: false });
  });
});

describe('releaseChildAgent', () => {
  it('leaves a release to a Worker with a ledger, so a reserved slot is never dropped', async () => {
    const released = releaseChildAgent(
      { scope: 'scope', principal: 'owner', tree: ROOT, childWorkflowId: 'bureau-child' },
      undefined,
    );
    expect(await rejectionOf(released)).toMatchObject({
      type: 'BUREAU_DELEGATION_LEDGER_MISSING',
      nonRetryable: false,
    });
  });
});

describe('isChildRunTool', () => {
  it("knows Bureau's child-run tools by the names a model calls them, and no other tool", () => {
    const { tools } = createDeferredChildTools({
      allowed: [],
      principal: 'owner',
      assets: undefined,
    });
    const lookalike = createTool({
      name: 'child-runs-dispatch',
      version: '1.0.0',
      description: 'Not Bureau’s.',
      input: z.object({}),
      execute: async () => 'none',
    });
    const toolbox = extendToolbox(
      createToolbox([lookalike]),
      tools.map((tool) => tool.configuration),
    );
    expect(isChildRunTool(toolbox, 'bureau__child-runs-dispatch')).toBe(true);
    expect(isChildRunTool(toolbox, 'bureau__child-runs-wait')).toBe(true);
    expect(isChildRunTool(toolbox, 'child-runs-dispatch')).toBe(false);
  });
});

describe('checkChildAgentOptions', () => {
  it('refuses a budget no ledger counts, and a count that is no whole number', () => {
    const resolveAgent = () => definition;
    const audit = async () => {};
    expect(() =>
      checkChildAgentOptions({
        resolveAgent,
        audit,
        rootAuthority: { levels: 1, budget: { totalDescendants: 1 } },
      }),
    ).toThrow('A delegation budget needs a ledger that every Worker reaches.');
    expect(() =>
      checkChildAgentOptions({ resolveAgent, audit, rootAuthority: { levels: 1.5 } }),
    ).toThrow('Delegation levels and budgets must be whole numbers of at least zero.');
  });

  it("refuses child agents whose audit entries no writer records, as Weft's always are", () => {
    // A JavaScript host can leave out what the type requires.
    const unaudited = { resolveAgent: () => definition } as unknown as TemporalChildAgentOptions;
    expect(() => checkChildAgentOptions(unaudited)).toThrow(
      "Child agents need an audit writer for Weft's child entries.",
    );
  });
});
