/**
 * Scripted agents for failed runs in Chat, for the failure explanation (COR-2543) and Retry
 * (COR-3702): one whose run fails, and one that asks the Bureau to explain it. The failing agent's model throws, so its run settles
 * `failed` with a stored failure; the explainer reads the id of the run out of the person's message
 * (`Explain run <id>`), calls `bureau:tasks-explain` on it, and says it is done. Chat opens the
 * failure explanation panel inline over that call. Neither uses a provider.
 */
import type { BureauOwnTools } from '@lostgradient/bureau';
import { createAgent, stopWhen, type GenerateFunction } from '@lostgradient/operative';
import { createTool } from 'armorer';
import { z } from 'zod';
import { CHATGPT_RUN_FAILURE } from '~/src/lib/chatgpt-run-failure.ts';

/**
 * The agent whose run always fails, unless its message says when to stop failing (COR-3702): "Fail 2
 * times" fails that often before its first words, and "Fail partway" once after part of a reply. It
 * answers after that, so a Retry in Chat has something to answer. With "slowly" each model call takes
 * as long as a real one, so the page has joined the run before it ends.
 */
export const FAILING_AGENT_NAME = 'e2e-failing';
export const PLAN_LIMIT_PARTIAL_REPLY = 'The first section of your notes is ready.';
export const PLAN_LIMIT_RETRIED_REPLY = 'The second section of your notes is ready.';
export const PLAN_LIMIT_AGENT_NAME = 'e2e-plan-limit';

/** The agent that explains a failed run. */
export const EXPLAINER_AGENT_NAME = 'failure-explainer';

const notesTool = createTool({
  name: 'look-up-notes',
  description: 'Reads additional notes for the second section.',
  input: z.object({}),
  execute: async () => 'Additional notes.',
});

export const RETRY_PARTIAL_REPLY = 'Order 4471 arrived damaged.';
export const RETRY_REPLY = 'The refund for order 4471 is on its way.';

/** The failing agent, in the shape the host's `extraAgents.agents` takes. */
export function createFailingAgents() {
  /** How often the model of each chat has failed. */
  const failures = new Map<string, number>();
  return {
    [FAILING_AGENT_NAME]: createAgent({
      name: FAILING_AGENT_NAME,
      description: 'Fails every run, or as often as its message says.',
      tools: { 'look-up-notes': notesTool },
      generate: (async ({ conversation, step }) => {
        const messages = conversation.getMessages();
        const { id } = conversation.current;
        const failed = failures.get(id) ?? 0;
        const asked = messages
          .map(({ content }) => (typeof content === 'string' ? content : ''))
          .join('\n');
        if (asked.includes('slowly')) await new Promise((resolve) => setTimeout(resolve, 1_500));
        const partway = asked.includes('Fail partway');
        const said = /Fail (\d+) times?/.exec(asked)?.[1];
        const times = partway ? 1 : Number(said ?? Infinity);
        if (failed >= times) return { content: RETRY_REPLY, toolCalls: [] };
        if (partway && step === 0) {
          return {
            content: RETRY_PARTIAL_REPLY,
            toolCalls: [{ id: 'look-up-order', name: 'look-up-notes', arguments: {} }],
          };
        }
        failures.set(id, failed + 1);
        throw new Error('The scripted model failed.');
      }) satisfies GenerateFunction,
    }),
    [PLAN_LIMIT_AGENT_NAME]: createAgent({
      name: PLAN_LIMIT_AGENT_NAME,
      description: 'Stops when the ChatGPT plan reaches its limit.',
      tools: { 'look-up-notes': notesTool },
      generate: (async ({ conversation, step }) => {
        const messages = conversation.getMessages();
        const opener = messages.find((message) => message.role === 'user');
        if (
          step === 0 &&
          typeof opener?.content === 'string' &&
          opener.content.startsWith('Two sections')
        ) {
          if (
            messages.some(
              ({ role, content }) => role === 'assistant' && content === PLAN_LIMIT_PARTIAL_REPLY,
            )
          ) {
            return { content: PLAN_LIMIT_RETRIED_REPLY, toolCalls: [] };
          }
          return {
            content: PLAN_LIMIT_PARTIAL_REPLY,
            toolCalls: [{ id: 'look-up-plan-notes', name: 'look-up-notes', arguments: {} }],
          };
        }
        if (typeof opener?.content === 'string' && opener.content.startsWith('Ineligible account'))
          throw new Error(CHATGPT_RUN_FAILURE['not-eligible']);
        if (
          typeof opener?.content === 'string' &&
          (opener.content.startsWith('Expired account') ||
            opener.content.startsWith('Two sections with an expired account'))
        )
          throw new Error(CHATGPT_RUN_FAILURE['sign-in-again']);
        throw new Error(CHATGPT_RUN_FAILURE['usage-limit']);
      }) satisfies GenerateFunction,
    }),
  };
}

/** The explainer, built from Bureau's own tools, in the shape `withBureauTools` takes. */
export const failureExplainerAgent = (tools: BureauOwnTools) =>
  createAgent({
    name: EXPLAINER_AGENT_NAME,
    description: 'Explains why a failed run failed, for Chat.',
    tools: { 'bureau:tasks-explain': tools['bureau:tasks-explain']! },
    generate: (async ({ conversation }) => {
      const messages = conversation.getMessages();
      if (messages.some((message) => message.toolResult !== undefined)) {
        return { content: 'That run failed; the explanation is above.', toolCalls: [] };
      }
      const opener = messages.find((message) => message.role === 'user');
      const text = typeof opener?.content === 'string' ? opener.content : '';
      const runId = /Explain run (\S+)/.exec(text)?.[1];
      if (runId === undefined) return { content: 'Name the run to explain.', toolCalls: [] };
      return {
        content: '',
        toolCalls: [
          {
            id: 'failure-explanation-call',
            name: 'bureau__tasks-explain',
            arguments: { runId },
          },
        ],
      };
    }) satisfies GenerateFunction,
    stopWhen: stopWhen.noToolCalls(),
  });
