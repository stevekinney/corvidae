/**
 * COR-2859 — `TokenUsage.reportedCost` is what a provider says a request cost, in US dollars. It
 * is optional and additive: it round-trips through conversation JSON, a record written without it
 * reads back unchanged, and a value that is not a finite non-negative number is refused.
 */
import { describe, expect, test } from 'bun:test';

import { conversationSchema, messageSchema, tokenUsageSchema } from '../src/schemas';
import type { TokenUsage } from '../src/types';

const BASE: TokenUsage = { prompt: 10, completion: 5, total: 15 };

const fixture: unknown = await Bun.file(
  new URL('./fixtures/conversation-before-reported-cost.json', import.meta.url),
).json();

describe('tokenUsageSchema reportedCost', () => {
  test('accepts a finite, non-negative amount and keeps it', () => {
    for (const reportedCost of [0, 0.0000123, 0.01, 12.5]) {
      const parsed = tokenUsageSchema.safeParse({ ...BASE, reportedCost });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.reportedCost).toBe(reportedCost);
    }
  });

  test('leaves the field absent when the usage has none', () => {
    const parsed = tokenUsageSchema.parse(BASE);
    expect(Object.hasOwn(parsed, 'reportedCost')).toBe(false);
  });

  test('rejects a negative, NaN, infinite or non-numeric amount', () => {
    for (const reportedCost of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, '0.01']) {
      expect(tokenUsageSchema.safeParse({ ...BASE, reportedCost }).success).toBe(false);
    }
  });

  test('round-trips through conversation JSON', () => {
    const conversation = structuredClone(fixture) as {
      messages: Record<string, { tokenUsage?: TokenUsage }>;
    };
    conversation.messages['message-2']!.tokenUsage = { ...BASE, reportedCost: 0.004 };
    const revived: unknown = JSON.parse(JSON.stringify(conversation));
    const parsed = conversationSchema.parse(revived);
    expect(parsed.messages['message-2']?.tokenUsage?.reportedCost).toBe(0.004);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(revived);
  });

  test('a message with a negative reported cost is refused', () => {
    const message = (fixture as { messages: Record<string, unknown> }).messages['message-2'] as {
      tokenUsage: TokenUsage;
    };
    const invalid = { ...message, tokenUsage: { ...message.tokenUsage, reportedCost: -1 } };
    expect(messageSchema.safeParse(invalid).success).toBe(false);
  });
});

describe('a conversation stored before reportedCost existed', () => {
  test('parses unchanged and gains no reportedCost', () => {
    const parsed = conversationSchema.parse(fixture);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(fixture);
    const usage = parsed.messages['message-2']?.tokenUsage;
    expect(usage).toEqual({ prompt: 120, completion: 14, total: 134, cacheReadTokens: 80 });
    expect(Object.hasOwn(usage ?? {}, 'reportedCost')).toBe(false);
  });
});
