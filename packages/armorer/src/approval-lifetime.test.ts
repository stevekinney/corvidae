import { describe, expect, it } from 'bun:test';

import { z } from 'zod';

import { createProcessLocalApprovalStateStore } from './approval-binding';
import {
  approvalResolutionSecret as approvalSecret,
  createApprovalResolutionMapStore,
  createApprovalResolutionRequestContext as createRequestContext,
  approvalResolutionOwnerId as ownerId,
  requireSignedApproval,
} from './approval-resolution-test-helpers';
import { createTool, createToolCall } from './create-tool';
import { createToolbox } from './create-toolbox';
import { createToolResultCache, withToolboxIdempotency } from './idempotency';
import type { ToolboxExecuteOptions } from './toolbox-contracts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A toolbox whose tool asks on the first call and again for the arguments `again`. */
function asking() {
  let now = 1_000_000;
  const ran: string[] = [];
  const tool = createTool({
    name: 'refund',
    version: '1.0.0',
    description: 'Refund an order',
    input: z.object({ order: z.string() }),
    policy: {
      beforeExecute: ({ params }) =>
        (params as { order: string }).order === 'again'
          ? { status: 'needs_approval', reason: `Refund ${ran.length} at ${now}` }
          : { status: 'needs_approval', reason: 'Refund' },
    },
    execute: async ({ order }) => {
      ran.push(order);
      return 'refunded';
    },
  });
  const toolbox = createToolbox([tool], {
    approvalSecret,
    approvalStateStore: createProcessLocalApprovalStateStore(() => now),
    approvalNow: () => now,
  });
  return {
    toolbox,
    ran,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    ask: (options: ToolboxExecuteOptions = {}, order = 'order-1') =>
      toolbox.execute(createToolCall(tool.name, { order }, 'call-1'), {
        ownerId,
        requestContext: createRequestContext(),
        ...options,
      }),
  };
}

const lifetimeOf = (approval: ReturnType<typeof requireSignedApproval>) =>
  approval.approvalBinding!.expiresAt - approval.approvalBinding!.issuedAt;

describe('approvalLifetimeMilliseconds', () => {
  it('keeps the lifetime of the toolbox when the execution gives none', async () => {
    const fixture = asking();
    expect(lifetimeOf(requireSignedApproval(await fixture.ask()))).toBe(5 * 60_000);
    expect(
      lifetimeOf(
        requireSignedApproval(await fixture.ask({ approvalLifetimeMilliseconds: () => undefined })),
      ),
    ).toBe(5 * 60_000);
  });

  it('runs an approved call at 23 hours and refuses it at 25', async () => {
    for (const [hours, runs] of [
      [23, 1],
      [25, 0],
    ] as const) {
      const fixture = asking();
      const approval = requireSignedApproval(
        await fixture.ask({ approvalLifetimeMilliseconds: async () => DAY }),
      );
      expect(lifetimeOf(approval)).toBe(DAY);
      fixture.advance(hours * HOUR);
      const resumed = await fixture.toolbox
        .resumeApproval(approval, { ownerId, requestContext: createRequestContext() })
        .then(
          () => 'ran',
          (error: unknown) => (error as { code?: string }).code,
        );
      expect(resumed).toBe(runs === 1 ? 'ran' : 'expired');
      expect(fixture.ran).toHaveLength(runs);
    }
  });

  it('gives a call that is asked again on resumption the same lifetime', async () => {
    const fixture = asking();
    const approval = requireSignedApproval(
      await fixture.ask({ approvalLifetimeMilliseconds: DAY }),
    );
    fixture.advance(HOUR);
    const again = await fixture.toolbox.resumeApproval(approval, {
      ownerId,
      requestContext: createRequestContext(),
      arguments: { order: 'again' },
      approvalLifetimeMilliseconds: DAY,
    });
    expect(lifetimeOf(requireSignedApproval(again))).toBe(DAY);
    expect(fixture.ran).toEqual([]);
  });

  it('reaches a toolbox that caches results by idempotency key', async () => {
    const fixture = asking();
    const cached = withToolboxIdempotency(fixture.toolbox, {
      cache: createToolResultCache({ store: createApprovalResolutionMapStore() }),
      tenantId: 'approval-lifetime-tenant',
    });
    const result = await cached.execute(createToolCall('refund', { order: 'order-1' }, 'call-1'), {
      ownerId,
      requestContext: createRequestContext(),
      approvalLifetimeMilliseconds: DAY,
    });
    expect(lifetimeOf(requireSignedApproval(result))).toBe(DAY);
  });

  it('fails the call, with no approval asked, for a lifetime it cannot use', async () => {
    for (const lifetime of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await asking().ask({ approvalLifetimeMilliseconds: lifetime });
      expect(result).toMatchObject({
        outcome: 'error',
        error: { message: 'approvalLifetimeMilliseconds must be finite and positive.' },
      });
    }
    const thrown = await asking().ask({
      approvalLifetimeMilliseconds: () => Promise.reject(new Error('unavailable')),
    });
    expect(thrown).toMatchObject({ outcome: 'error', error: { message: 'unavailable' } });
  });
});
