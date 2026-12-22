import { SemanticEventV2Schema } from '@lostgradient/backchannel/semantic-events-v2';
import type { CodexReading, GetAccountRateLimitsResponse } from '@lostgradient/codex-app-server';
import { describe, expect, it } from 'bun:test';

import { codexQuotaOf } from './codex-quota.ts';

/** The revision 2 event of a plan's harness call that carries `quota`. */
const planEvent = (quota: unknown) => ({
  version: 2,
  streamId: 'stream',
  eventId: 'event',
  observationId: 'dispatch',
  sequence: 1,
  observedAt: '2026-01-01T00:00:00.000Z',
  phase: 'committed',
  identity: { run: { kind: 'agent-run', scope: 'scope', id: 'run' } },
  kind: 'model',
  observation: {
    provider: 'redacted',
    model: 'redacted',
    outcome: 'succeeded',
    billing: 'plan',
    purpose: 'agent-harness',
    senderClaim: { runtime: 'local' },
    usage: {
      inputTokens: { source: 'unknown' },
      outputTokens: { source: 'unknown' },
      cachedInputTokens: { source: 'unknown' },
      reasoningTokens: { source: 'unknown' },
    },
    quota,
  },
});

// Codex gives a share to many places; the wire takes at most twelve fraction digits.
const decimal = (value: number) => value.toFixed(12).replace(/\.?0+$/, '');

describe('the plan quota Codex reports', () => {
  const observedAt = Date.parse('2026-01-01T00:00:00.000Z');

  it.each([0, 37.5, 33.3, 99.999999999999, 100])(
    'fits the semantic event wire when %d percent is used',
    (usedPercent) => {
      // `resetsAt` is in Unix seconds, and the window is a number of minutes.
      const primary = { usedPercent, windowDurationMins: 300, resetsAt: 1_767_243_600 };
      const reading = {
        status: 'known',
        value: { rateLimits: { primary } },
      } as unknown as CodexReading<GetAccountRateLimitsResponse>;
      const measured = codexQuotaOf(reading, observedAt)!;
      expect(measured.unit).toBe('percent');

      // The wire has no `limit` for a percentage: the whole is 100, which Codex's shape restates.
      const parsed = SemanticEventV2Schema.safeParse(
        planEvent({
          unit: measured.unit,
          remaining: decimal(measured.remaining),
          window: { minutes: primary.windowDurationMins },
          observedAt: new Date(measured.observedAt!).toISOString(),
          resetsAt: new Date(primary.resetsAt * 1000).toISOString(),
        }),
      );
      expect(parsed.success).toBe(true);
    },
  );
});
