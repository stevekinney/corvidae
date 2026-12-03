/**
 * One run's tool calls, read from the chat thread the run belongs to. The Bureau names the rows of
 * a run's steps `<runId>:step:<n>`, and the result of a call `<row>:result:<callId>`, so the rows
 * of this run are the ones that begin with its identifier. A thread is AG-UI messages: an
 * assistant row carries `toolCalls`, and a `tool` row carries the call's result, with its outcome
 * in the `conversationalist:toolResult` metadata.
 */
import { z } from 'zod';

import { resultSummary } from '~/src/lib/tool-text.ts';
import { deniedApprovalOutcome } from '~/src/routes/chat/approval-decision-words.ts';
import {
  recordedDecision,
  type ToolCallEntry,
  type ToolCallState,
} from '~/src/routes/chat/tool-activity.ts';

const toolCallSchema = z.object({
  id: z.string(),
  function: z.object({ name: z.string(), arguments: z.string().optional() }),
});
const assistantSchema = z.object({
  id: z.string(),
  role: z.literal('assistant'),
  toolCalls: z.array(toolCallSchema).optional(),
});
const toolSchema = z.object({
  id: z.string(),
  role: z.literal('tool'),
  toolCallId: z.string(),
  // Loose, so the decision a result row records beside its outcome survives for `recordedDecision`.
  metadata: z
    .looseObject({
      'conversationalist:toolResult': z
        .object({
          outcome: z.enum(['success', 'error', 'action_required']),
          content: z.unknown().optional(),
          error: z.object({ message: z.string().optional() }).optional(),
        })
        .optional(),
    })
    .optional(),
});

function parseArguments(text: string | undefined): unknown {
  if (text === undefined || text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Whether a person denied a refund among `calls`, which stopped it before it ran: the run finished
 * but its task, a refund, was not achieved (rows 54k, 56p, 56q).
 */
export function refundNotIssued(calls: readonly ToolCallEntry[]): boolean {
  return calls.some((call) => deniedApprovalOutcome(call) !== undefined);
}

/** The calls the run `runId` made, in order, each with where it stands. */
export function toolCallsOfRun(runId: string, messages: readonly unknown[]): ToolCallEntry[] {
  const results = new Map<string, z.infer<typeof toolSchema>>();
  for (const message of messages) {
    const parsed = toolSchema.safeParse(message);
    if (parsed.success && parsed.data.id.startsWith(`${runId}:`)) {
      results.set(parsed.data.toolCallId, parsed.data);
    }
  }
  const entries: ToolCallEntry[] = [];
  for (const message of messages) {
    const parsed = assistantSchema.safeParse(message);
    if (!parsed.success || !parsed.data.id.startsWith(`${runId}:`)) continue;
    for (const call of parsed.data.toolCalls ?? []) {
      const row = results.get(call.id);
      const result = row?.metadata?.['conversationalist:toolResult'];
      const decision = recordedDecision(row?.metadata);
      const state: ToolCallState =
        result === undefined
          ? 'running'
          : result.outcome === 'action_required'
            ? 'needs-you'
            : result.outcome === 'error'
              ? 'failed'
              : 'done';
      entries.push({
        callId: call.id,
        name: call.function.name,
        arguments: parseArguments(call.function.arguments),
        state,
        summary:
          state === 'failed'
            ? (result?.error?.message ?? resultSummary(result?.content, call.function.name))
            : state === 'done'
              ? resultSummary(result?.content, call.function.name)
              : '',
        result: result?.content,
        ...(decision === undefined ? {} : { decision }),
      });
    }
  }
  return entries;
}
