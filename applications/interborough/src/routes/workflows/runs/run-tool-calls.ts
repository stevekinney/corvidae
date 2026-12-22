/**
 * One run's tool calls, read from the chat thread the run belongs to. The Bureau names the rows of
 * a run's steps `<runId>:step:<n>`, and the result of a call `<row>:result:<callId>`, so the rows
 * of this run are the ones that begin with its identifier. A thread is AG-UI messages: an
 * assistant row carries `toolCalls`, and a `tool` row carries the call's result, with its outcome
 * in the `conversationalist:toolResult` metadata.
 */
import { ToolMessageSchema } from '@ag-ui/core/schemas';
import { fromAGUIToolMessage } from 'conversationalist';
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
  content: z.union([z.string(), z.array(z.unknown())]).optional(),
  error: z.string().optional(),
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

function resultOf(row: z.infer<typeof toolSchema> | undefined):
  | {
      outcome: 'success' | 'error' | 'action_required';
      content?: unknown;
      error?: { message?: string };
    }
  | undefined {
  if (row === undefined) return undefined;
  const structured = row.metadata?.['conversationalist:toolResult'];
  if (structured !== undefined) return structured;
  const message = ToolMessageSchema.safeParse(row);
  return message.success ? fromAGUIToolMessage(message.data) : undefined;
}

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

/**
 * The ids of the calls `runId` made: the calls its assistant rows declare, unless an earlier row
 * of another run declared the same call first. Approving a call starts a continuation run that
 * records the call's outcome under its own identifier, so a call belongs to the run that asked for
 * it and not to the run that answered it (row 56l).
 */
export function callIdsOfRun(runId: string, messages: readonly unknown[]): Set<string> {
  const declaredBy = new Map<string, boolean>();
  for (const message of messages) {
    const parsed = assistantSchema.safeParse(message);
    if (!parsed.success) continue;
    const own = parsed.data.id.startsWith(`${runId}:`);
    for (const call of parsed.data.toolCalls ?? []) {
      if (!declaredBy.has(call.id)) declaredBy.set(call.id, own);
    }
  }
  return new Set([...declaredBy].filter(([, own]) => own).map(([callId]) => callId));
}

/** The calls the run `runId` made, in order, each with where it stands. */
export function toolCallsOfRun(runId: string, messages: readonly unknown[]): ToolCallEntry[] {
  const owned = callIdsOfRun(runId, messages);
  // The outcome of a call is the last row that answers it, whichever run wrote it, so a
  // continuation run's outcome (Approved, then the call's result) joins the run that asked.
  const results = new Map<string, z.infer<typeof toolSchema>>();
  for (const message of messages) {
    const parsed = toolSchema.safeParse(message);
    if (!parsed.success || !owned.has(parsed.data.toolCallId)) continue;
    const held = results.get(parsed.data.toolCallId);
    const heldOutcome = resultOf(held)?.outcome;
    const outcome = resultOf(parsed.data)?.outcome;
    // A stale copy of the waiting row never takes back an outcome already written.
    if (
      heldOutcome !== undefined &&
      (outcome === undefined || (outcome === 'action_required' && heldOutcome !== outcome))
    ) {
      continue;
    }
    results.set(parsed.data.toolCallId, parsed.data);
  }
  const entries: ToolCallEntry[] = [];
  for (const message of messages) {
    const parsed = assistantSchema.safeParse(message);
    if (!parsed.success || !parsed.data.id.startsWith(`${runId}:`)) continue;
    for (const call of parsed.data.toolCalls ?? []) {
      if (!owned.has(call.id)) continue;
      const row = results.get(call.id);
      const result = resultOf(row);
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
