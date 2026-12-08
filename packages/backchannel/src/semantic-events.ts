import { z } from 'zod';

const opaqueIdSchema = z.string().min(1).max(2048);
const labelSchema = z.string().min(1).max(128);
const countSchema = z.int().nonnegative();

const sessionSchema = z.strictObject({
  kind: z.literal('session'),
  scope: opaqueIdSchema,
  id: opaqueIdSchema,
});

const agentRunSchema = z.strictObject({
  kind: z.literal('agent-run'),
  scope: opaqueIdSchema,
  id: opaqueIdSchema,
});

const temporalExecutionSchema = z.strictObject({
  kind: z.literal('execution'),
  engine: z.literal('temporal'),
  reference: z.strictObject({
    kind: z.literal('workflow-execution'),
    connectionId: opaqueIdSchema,
    namespace: z.string().min(1).max(255),
    workflowId: opaqueIdSchema,
    runId: z.uuid(),
  }),
});

const targetSchema = z.discriminatedUnion('kind', [agentRunSchema, temporalExecutionSchema]);
const operationSchema = z.strictObject({
  kind: z.literal('operation'),
  scope: opaqueIdSchema,
  id: opaqueIdSchema,
  name: labelSchema,
  target: targetSchema,
});

const attemptSchema = z.strictObject({
  kind: z.literal('attempt'),
  scope: opaqueIdSchema,
  id: opaqueIdSchema,
  execution: temporalExecutionSchema,
});

const parentSchema = z.discriminatedUnion('relation', [
  z.strictObject({ relation: z.literal('agent-child'), reference: agentRunSchema }),
  z.strictObject({ relation: z.literal('workflow-child'), reference: temporalExecutionSchema }),
]);

/**
 * Application context is optional. Native producers can attach an exact execution from the SDK.
 * A product Run alone also identifies a valid observation while its engine mapping is unavailable.
 */
export const SemanticEventIdentitySchema = z
  .strictObject({
    session: sessionSchema.optional(),
    run: agentRunSchema.optional(),
    execution: temporalExecutionSchema.optional(),
    operation: operationSchema.optional(),
    attempt: attemptSchema.optional(),
    parent: parentSchema.optional(),
  })
  .superRefine(({ run, execution, attempt }, context) => {
    if (!run && !execution) {
      context.addIssue({ code: 'custom', message: 'Provide an agent Run or exact execution.' });
    }
    if (!attempt) return;
    const target = attempt.execution.reference;
    const actual = execution?.reference;
    if (
      !actual ||
      actual.connectionId !== target.connectionId ||
      actual.namespace !== target.namespace ||
      actual.workflowId !== target.workflowId ||
      actual.runId !== target.runId
    ) {
      context.addIssue({
        code: 'custom',
        path: ['attempt', 'execution'],
        message: 'An attempt must refer to the same exact execution as the observation.',
      });
    }
  });

const standardOutcomes = ['started', 'succeeded', 'failed'] as const;
const modelOutcomeSchema = z.enum(standardOutcomes);
const toolOutcomeSchema = z.enum([...standardOutcomes, 'denied', 'canceled', 'paused']);
const eventFields = {
  version: z.literal(1),
  eventId: opaqueIdSchema,
  streamId: opaqueIdSchema,
  observationId: opaqueIdSchema,
  sequence: z.int().positive(),
  observedAt: z.iso.datetime(),
  phase: z.enum(['provisional', 'committed']),
  identity: SemanticEventIdentitySchema,
};

/** A versioned, metadata-only event contract. Unknown fields are rejected at every level. */
export const SemanticEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...eventFields,
    kind: z.literal('model'),
    observation: z.strictObject({
      provider: labelSchema,
      model: labelSchema,
      outcome: modelOutcomeSchema,
      inputTokens: countSchema.optional(),
      outputTokens: countSchema.optional(),
    }),
  }),
  z.strictObject({
    ...eventFields,
    kind: z.literal('tool'),
    observation: z.strictObject({
      name: labelSchema,
      outcome: toolOutcomeSchema,
    }),
  }),
  z.strictObject({
    ...eventFields,
    kind: z.literal('approval'),
    observation: z.strictObject({
      approvalId: opaqueIdSchema,
      decision: z.enum([
        'requested',
        'approved',
        'denied',
        'rejected',
        'expired',
        'canceled',
        'revoked',
        'superseded',
      ]),
    }),
  }),
  z.strictObject({
    ...eventFields,
    kind: z.literal('artifact'),
    observation: z.strictObject({
      artifactId: opaqueIdSchema,
      mediaType: labelSchema.optional(),
      byteLength: countSchema.optional(),
    }),
  }),
]);

/** A validated version 1 semantic observation, including its exact execution or agent Run. */
export type SemanticEvent = z.infer<typeof SemanticEventSchema>;

/** Deduplicate retransmissions in the producer scope resolved by the ingest service. */
export function semanticEventKey(
  producerScope: string,
  event: Pick<SemanticEvent, 'eventId'>,
): string {
  return JSON.stringify([producerScope, event.eventId]);
}

/** Group provisional and committed observations without conflating them for deduplication. */
export function semanticObservationKey(
  producerScope: string,
  event: Pick<SemanticEvent, 'streamId' | 'kind' | 'observationId'>,
): string {
  return JSON.stringify([producerScope, event.streamId, event.kind, event.observationId]);
}

/** Compare validated events in one producer scope and stream. Gaps are valid. */
export function compareSemanticEventOrder(
  left: Pick<SemanticEvent, 'streamId' | 'eventId' | 'sequence'>,
  right: Pick<SemanticEvent, 'streamId' | 'eventId' | 'sequence'>,
): number {
  if (left.streamId !== right.streamId) {
    throw new Error('Events from different streams have no shared order.');
  }
  if (left.sequence === right.sequence && left.eventId !== right.eventId) {
    throw new Error('Distinct events in the same stream cannot share a sequence.');
  }
  return left.sequence - right.sequence;
}
