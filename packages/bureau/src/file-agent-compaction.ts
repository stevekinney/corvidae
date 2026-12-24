/**
 * How a file agent compacts its conversation (COR-1866): the `onCompact` of the agent's
 * `contextManagement`, which summarizes the older messages with the deployment's summarizer model.
 *
 * The summarizer is the `context.summarizerModel` setting, resolved when a compaction runs and not
 * when the agent is built, so a change to the setting reaches an agent that is already running:
 * the next compaction uses the new model. When none is configured by then (the setting was
 * unset, or the model's row turned off) the compaction is skipped, once reported, and the run
 * goes on with the conversation as it is; the catalog lists the agent `invalid` from the next scan,
 * so no new run starts on it. A summarizer that is configured but fails ends the step as any
 * failed compaction does, and so does one the model policy forbids (COR-1996): it fails with a
 * `ModelPolicyDeniedError` before the provider is called, and is never skipped.
 *
 * @module file-agent-compaction
 */

import type {
  AgentInput,
  AgentRunContext,
  ContextManagementOptions,
  GenerateFunction,
  StepContext,
} from '@lostgradient/operative';
import type { AnyRunnableAgent } from './agent-catalog';
import {
  createContextCompactor,
  hasDefinitionResolver,
  OPERATIVE_RESOLVE_RUN_OPTIONS,
} from '@lostgradient/operative';
import { createToolbox } from 'armorer';
import { Conversation, type Message, messageText } from 'conversationalist';
import { duringRun, forCurrentRun } from './model-call-run';

/** What the summarizer is told to do. */
export const COMPACTION_SYSTEM_PROMPT =
  'You compress the earlier part of a conversation between a user and an AI agent so the agent can continue it. Keep what the agent still needs: the user’s goals and instructions, decisions made, facts and names, file paths and identifiers, results of tool calls that matter, and work still open. Leave out pleasantries and detail that no longer matters. Reply with the summary only.';

/** The most characters of a tool call's arguments the summarizer is shown. */
const TOOL_ARGUMENTS_LIMIT = 500;

/** One message as the summarizer reads it: its text, and the tool call or result it carries. */
function describeMessage(message: Message): string {
  const parts: string[] = [];
  const text = messageText(message);
  if (text !== '') parts.push(text);
  // A tool call's name and arguments are not in its text, and are the record of what was done.
  const { toolCall, toolResult } = message;
  if (toolCall !== undefined) {
    const serialized = JSON.stringify(toolCall.arguments) ?? '';
    const shown =
      serialized.length > TOOL_ARGUMENTS_LIMIT
        ? `${serialized.slice(0, TOOL_ARGUMENTS_LIMIT)}…`
        : serialized;
    parts.push(`called tool "${toolCall.name}" (call ${toolCall.id}) with ${shown}`);
  }
  if (toolResult !== undefined) {
    parts.push(`result of call ${toolResult.callId}: ${toolResult.outcome}`);
  }
  return parts.join('\n');
}

/** The conversation as plain text, one message per block, for the summarizer to read. */
export function transcriptOf(messages: ReadonlyArray<Message>): string {
  return messages
    .map((message) => `[${message.role}]\n${describeMessage(message)}`.trimEnd())
    .join('\n\n');
}

/** What {@link createFileAgentCompactor} needs from the Bureau. */
export interface FileAgentCompactorOptions {
  /**
   * The generate function of the summarizer model as it is configured now, or `undefined` when
   * none is. Called for every compaction. It throws when the summarizer is one the model policy
   * forbids, which fails the step.
   */
  readonly summarizer: () => GenerateFunction | undefined;
  /** Where a skipped compaction is reported. */
  readonly diagnose: (message: string, cause: unknown) => void;
  /** The agent's identifier, for the report. */
  readonly agentId: string;
}

/** The `onCompact` of a file agent that has `compaction` enabled. */
export function createFileAgentCompactor(
  options: FileAgentCompactorOptions,
): (conversation: Conversation, context: StepContext) => Promise<void> {
  let reported = false;
  return async (conversation, context) => {
    const generate = options.summarizer();
    if (generate === undefined) {
      if (!reported) {
        reported = true;
        options.diagnose(
          `Agent "${options.agentId}" has compaction enabled, but no summarizer model is configured, so its conversation is not compacted.`,
          undefined,
        );
      }
      return;
    }
    const ask = forCurrentRun(generate);
    const compact = createContextCompactor({
      summarize: async (messages) => {
        const request = new Conversation();
        request.appendSystemMessage(COMPACTION_SYSTEM_PROMPT);
        request.appendUserMessage(transcriptOf(messages));
        const response = await ask({
          conversation: request,
          step: 0,
          signal: context.signal,
          toolbox: createToolbox(),
        });
        if (response.content.trim() === '') {
          throw new Error('The summarizer model returned no summary.');
        }
        return response.content;
      },
    });
    try {
      await compact(conversation, context);
    } catch (error) {
      // COR-3235 — a run that may not use the summarizer goes on with the conversation as it is:
      // failing the step would fail every later one too, on a chat whose own model it may use.
      if (!isCallerRefusal(error)) throw error;
      options.diagnose(
        `Agent "${options.agentId}" could not compact its conversation: this run may not use the summarizer model.`,
        error,
      );
    }
  };
}

/**
 * Whether a provider refused the call because of who asked, as distinct from a model the model
 * policy forbids: `explanation: 'permission'`, as a host's eligibility policy reports it, or
 * `withheldFromCaller`, on the refusal of a model the caller is not to know of.
 */
function isCallerRefusal(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (Reflect.get(error, 'explanation') === 'permission' ||
      Reflect.get(error, 'withheldFromCaller') === true)
  );
}

/**
 * COR-3235 — makes each run of `agent` that names a run ID compact as that run, whether it is
 * started with `run()` or from its resolved options, as a durable run is.
 */
export function bindCompactionToRuns(agent: AnyRunnableAgent): void {
  const run = agent.run.bind(agent);
  const resolve = hasDefinitionResolver(agent)
    ? agent[OPERATIVE_RESOLVE_RUN_OPTIONS].bind(agent)
    : undefined;
  Object.assign(agent, {
    run: (input: AgentInput, context?: AgentRunContext) =>
      context?.runId === undefined
        ? run(input, context)
        : duringRun(context.runId, () => run(input, context)),
    ...(resolve === undefined
      ? {}
      : {
          [OPERATIVE_RESOLVE_RUN_OPTIONS]: async (input: AgentInput, context?: AgentRunContext) => {
            const options = await resolve(input, context);
            const { contextManagement, runId } = options;
            return contextManagement === undefined || runId === undefined
              ? options
              : { ...options, contextManagement: compactingRun(contextManagement, runId) };
          },
        }),
  });
}

/**
 * COR-3235 — `contextManagement` bound to run `runId`, so the summary its compaction asks for is
 * asked for that run.
 */
function compactingRun(
  contextManagement: ContextManagementOptions,
  runId: string,
): ContextManagementOptions {
  const { onCompact } = contextManagement;
  return {
    ...contextManagement,
    onCompact: (conversation, context) => duringRun(runId, () => onCompact(conversation, context)),
  };
}
