/**
 * The stored record of one model call, version 1, and the one event it publishes. The record is a
 * persisted format on people's machines: a released field is never renamed, reordered or given a
 * new meaning, and a change needs a new version. It holds no input, output, tool argument,
 * credential or amount.
 *
 * @module model-call-record
 */
import { SemanticEventIdentitySchema } from '@lostgradient/backchannel/semantic-events';
import {
  SemanticEventV2Schema,
  type SemanticEventV2,
} from '@lostgradient/backchannel/semantic-events-v2';
import { z } from 'zod';

import { ownData } from './enrollment-record.ts';

/** Every record's key is this and its operation. */
export const MODEL_CALL_KEY_PREFIX = 'worker-host:model-call:';

export function modelCallKey(operationId: string): string {
  return `${MODEL_CALL_KEY_PREFIX}${operationId}`;
}

const identifier = z.string().min(1).max(2048);
const name = z.string().min(1).max(256);
const count = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

const usageSchema = z.strictObject({
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  cachedInputTokens: count.optional(),
  reasoningTokens: count.optional(),
});

/** The token counts a provider reported for one call. An absent count is unknown, never zero. */
export type ModelCallUsage = z.infer<typeof usageSchema>;

const fields = {
  version: z.literal(1),
  operationId: identifier,
  activity: name,
  principal: name,
  scope: name,
  installationId: name,
  connection: z.strictObject({ scope: name, id: name }),
  provider: name,
  model: name,
  billing: z.enum(['api-key', 'plan', 'platform', 'none']),
  purpose: z.enum(['model-inference', 'agent-harness']),
  identity: SemanticEventIdentitySchema,
  sentAt: z.iso.datetime(),
  published: z.boolean(),
};

const ModelCallRecordSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...fields, state: z.literal('sending') }),
  z.strictObject({
    ...fields,
    state: z.literal('answered'),
    status: z.enum(['completed', 'reauthentication', 'quota', 'ambiguous']),
    endedAt: z.iso.datetime(),
    usage: usageSchema.optional(),
    reference: identifier.optional(),
  }),
]);

export type ModelCallRecord = z.infer<typeof ModelCallRecordSchema>;

/** The canonical bytes of a record. Field order follows the schema, never the caller's object. */
export function encodeModelCallRecord(record: ModelCallRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(ModelCallRecordSchema.parse(ownData(record))));
}

/**
 * Strictly reads stored bytes. Only the canonical encoding of version 1 is accepted, so anything
 * else, a newer version included, reads as `undefined` and is left as it is.
 */
export function decodeModelCallRecord(bytes: Uint8Array): ModelCallRecord | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = ModelCallRecordSchema.safeParse(ownData(JSON.parse(text)));
    return parsed.success && JSON.stringify(parsed.data) === text ? parsed.data : undefined;
  } catch {
    return;
  }
}

function tokens(reported: number | undefined) {
  return reported === undefined
    ? ({ source: 'unknown' } as const)
    : ({ source: 'provider-reported', tokens: reported } as const);
}

function outcomeOf(record: ModelCallRecord) {
  if (record.state === 'sending' || record.status === 'ambiguous') return 'started';
  return record.status === 'completed' ? 'succeeded' : 'failed';
}

/**
 * The event of a record, made from the record alone, so that every publication of it is the same.
 * `undefined` when the event schema refuses it.
 */
export function modelCallEvent(record: ModelCallRecord): SemanticEventV2 | undefined {
  const outcome = outcomeOf(record);
  const usage = record.state === 'answered' ? record.usage : undefined;
  const reference = record.state === 'answered' ? record.reference : undefined;
  const streamId = `worker-model:${record.operationId}`;
  const parsed = SemanticEventV2Schema.safeParse({
    version: 2,
    kind: 'model',
    eventId: `${streamId}:1`,
    streamId,
    observationId: record.operationId,
    sequence: 1,
    observedAt:
      record.state === 'answered' && outcome !== 'started' ? record.endedAt : record.sentAt,
    phase: 'committed',
    identity: record.identity,
    observation: {
      provider: record.provider,
      model: record.model,
      outcome,
      billing: record.billing,
      purpose: record.purpose,
      connection: record.connection,
      senderClaim: {
        runtime: 'local',
        enforcement: { boundary: 'host' },
        worker: { scope: record.scope, id: record.installationId },
      },
      usage: {
        inputTokens: tokens(usage?.inputTokens),
        outputTokens: tokens(usage?.outputTokens),
        cachedInputTokens: tokens(usage?.cachedInputTokens),
        reasoningTokens: tokens(usage?.reasoningTokens),
      },
      ...(reference === undefined
        ? {}
        : {
            evidence: [
              { kind: 'provider-response', reference: { scope: record.provider, id: reference } },
            ],
          }),
    },
  });
  return parsed.success ? parsed.data : undefined;
}

/** What a `send` reported, cut down to what the event schema accepts; the rest is left out. */
export function acceptedReport(
  sending: ModelCallRecord,
  usage: ModelCallUsage | undefined,
  reference: string | undefined,
): Readonly<{ usage?: ModelCallUsage; reference?: string }> {
  const accepts = (part: Readonly<{ usage?: ModelCallUsage; reference?: string }>) =>
    modelCallEvent({
      ...sending,
      state: 'answered',
      status: 'completed',
      endedAt: sending.sentAt,
      ...part,
    }) !== undefined;
  return {
    ...(usage !== undefined && usageSchema.safeParse(usage).success && accepts({ usage })
      ? { usage }
      : {}),
    ...(typeof reference === 'string' && accepts({ reference }) ? { reference } : {}),
  };
}
