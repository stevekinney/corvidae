/**
 * The one Activity this Worker hosts: the text messages of one model step to the approved model,
 * over this machine's own connection. It makes one provider request, offers no tool and never
 * retries. What it takes and returns is read by Interborough (COR-3669), which is built apart from
 * this Worker, so both shapes are a contract.
 */
import { ProviderFailure } from '@lostgradient/model-connections';
import {
  createOpenAIResponsesConnection,
  OpenAIConnectionError,
  type OpenAIConnectionFailureDetail,
} from '@lostgradient/operative-openai/connection';
import type { WorkerConnectionActivities, WorkerModelActivity } from '@lostgradient/worker-host';
import { createToolbox } from 'armorer';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import type { ConnectionPorts } from './connection-session.ts';

export const modelActivityName = 'model.generate';

const inputSchema = z.strictObject({
  messages: z
    .array(z.strictObject({ role: z.enum(['system', 'user', 'assistant']), content: z.string() }))
    .min(1),
});

/** What the call answered. A count the provider did not state is absent. */
const outputSchema = z.object({
  text: z.string(),
  usage: z.object({
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cachedInputTokens: z.number().optional(),
  }),
});

/**
 * The most bytes a result may have as JSON. Weft closes the connection on a message over 4 MiB
 * (`WEBSOCKET_MAX_PAYLOAD_BYTES`, which it does not export), and its client then sends the same
 * message again for good, with every later answer behind it. The 4 KiB are for what the message
 * says besides the result: its kind, the operation's ID and the attempt's token.
 *
 * @internal Exported so its test measures against it.
 */
export const MAXIMUM_RESULT_BYTES = 4 * 1024 * 1024 - 4 * 1024;

/** Whether Weft takes `output` in the one message that carries it, in the result it is sent in. */
function fitsInAMessage(output: z.infer<typeof outputSchema>): boolean {
  const result = { status: 'completed', dispatched: true, output };
  return Buffer.byteLength(JSON.stringify(result), 'utf8') <= MAXIMUM_RESULT_BYTES;
}

type Usage = NonNullable<OpenAIConnectionFailureDetail['usage']>;

/** The counts as the provider reported them: its input count includes the cached tokens. */
function reportedCounts(usage: Usage | undefined) {
  if (usage === undefined) return {};
  const stated = (count: 'prompt' | 'completion') => usage.unstated?.includes(count) !== true;
  return {
    ...(stated('prompt') ? { inputTokens: usage.prompt + (usage.cacheReadTokens ?? 0) } : {}),
    ...(stated('completion') ? { outputTokens: usage.completion } : {}),
    ...(usage.cacheReadTokens === undefined ? {} : { cachedInputTokens: usage.cacheReadTokens }),
  };
}

/** The usage a failure follows, which a refusal or a limit was billed for. */
function usageOfFailure(error: unknown): Usage | undefined {
  if (!(error instanceof Error)) return undefined;
  return Object.getOwnPropertyDescriptor(error, 'usage')?.value as Usage | undefined;
}

export type ModelActivityOptions = {
  readonly fetch: ConnectionPorts['fetch'];
  /** Told that the provider refused the credential itself. */
  readonly onRejected: () => void;
};

export function modelActivity({ fetch, onRejected }: ModelActivityOptions): WorkerModelActivity {
  return {
    name: modelActivityName,
    purpose: 'model-inference',
    output: outputSchema,
    available: () => true,
    async send(call) {
      const { messages } = inputSchema.parse(call.input);
      const conversation = new Conversation();
      conversation.appendMessages(...messages);
      const connection = createOpenAIResponsesConnection({
        admission: call.admission,
        connection: call.connection,
        request: call.request,
        fetch,
      });
      const report = (usage: Usage | undefined) => {
        if (usage !== undefined) call.report({ usage: reportedCounts(usage) });
      };
      try {
        const response = await connection.generate({ model: call.model })({
          conversation,
          step: 0,
          toolbox: createToolbox([]),
          signal: call.signal,
        });
        report(response.usage);
        const output = { text: response.content, usage: reportedCounts(response.usage) };
        // The step then ends as one whose answer was lost, and is never sent again.
        if (!fitsInAMessage(output)) throw new Error('The answer is too large to send.');
        return output;
      } catch (error) {
        report(usageOfFailure(error));
        if (!(error instanceof OpenAIConnectionError) || error.failure === undefined) throw error;
        if (error.failure === 'reauthorize' || error.failure === 'account-changed') onRejected();
        throw new ProviderFailure(error.failure);
      }
    },
  };
}

/**
 * The connection Activities, with input this Activity does not take refused before anything is
 * recorded or read. `onEnd` is told how every other delivery ended.
 */
export function withModelInput(
  activities: WorkerConnectionActivities,
  onEnd: (completed: boolean) => void,
): WorkerConnectionActivities {
  return {
    ...activities,
    async run(request, input, context) {
      if (!inputSchema.safeParse(input).success) return { status: 'denied', dispatched: false };
      const result = await activities.run(request, input, context);
      onEnd(result.status === 'completed');
      return result;
    },
  };
}
