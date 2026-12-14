import { createToolbox } from 'armorer';
import { Conversation } from 'conversationalist';
import {
  createOpenAIProvider,
  createOpenAIResponsesProvider,
  type OpenAIChatCompletionCreateRequest,
  type OpenAIClient,
  type OpenAIResponsesClient,
  type OpenAIResponsesCreateRequest,
  type OpenAIResponsesRequestOptions,
  type OpenAIResponsesStreamingClient,
} from './index.ts';

/** Exercises OpenAI request configuration without reaching the network. */
export async function runRuntimeSmoke(outbound?: typeof globalThis.fetch): Promise<void> {
  let requests = 0;
  const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests += 1;
    if (init?.method !== 'POST') throw new Error('OpenAI request was not a POST.');
    if (outbound !== undefined) return outbound(_input, init);
    return new Response('{}');
  };
  const client: OpenAIClient = {
    chat: {
      completions: {
        async create(params: OpenAIChatCompletionCreateRequest) {
          await fetch('https://provider.invalid/chat/completions', {
            method: 'POST',
            body: JSON.stringify(params),
          });
          return {
            choices: [{ message: { content: 'portable' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          };
        },
      },
    },
  };
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  await createOpenAIProvider({ model: 'gpt-4o-mini', client })({
    conversation,
    step: 0,
    toolbox: createToolbox([]),
  });
  if (requests !== 1) throw new Error('OpenAI provider did not construct one request.');

  const responsesClient: OpenAIResponsesClient = {
    responses: {
      async create(params: OpenAIResponsesCreateRequest) {
        await fetch('https://provider.invalid/responses', {
          method: 'POST',
          body: JSON.stringify(params),
        });
        return {
          id: 'resp_smoke',
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: 'portable' }],
            },
          ],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        };
      },
    },
  };
  const response = await createOpenAIResponsesProvider({
    model: 'gpt-4o-mini',
    client: responsesClient,
  })({ conversation, step: 0, toolbox: createToolbox([]) });
  // `requests` is mutated by the clients' fetch, so read it through a call, not a narrowed local.
  const issued = (): number => requests;
  if (response.content !== 'portable' || issued() !== 2) {
    throw new Error('OpenAI Responses provider did not construct one request.');
  }

  // A ChatGPT plan: a token function and an injected streaming client; the call collects a stream.
  let authorization: string | undefined;
  const planClient: OpenAIResponsesStreamingClient = {
    responses: {
      async create(params: OpenAIResponsesCreateRequest, options?: OpenAIResponsesRequestOptions) {
        authorization = options?.headers?.['Authorization'];
        await fetch('https://provider.invalid/responses', {
          method: 'POST',
          body: JSON.stringify(params),
        });
        return (async function* () {
          yield {
            type: 'response.output_item.done',
            output_index: 0,
            item: {
              type: 'message',
              content: [{ type: 'output_text', text: 'portable plan' }],
            },
          };
          yield {
            type: 'response.completed',
            response: {
              id: 'resp_plan',
              status: 'completed',
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          };
        })();
      },
    },
  };
  const planResponse = await createOpenAIResponsesProvider({
    model: 'gpt-5',
    client: planClient,
    token: () => 'smoke-token',
  })({ conversation, step: 0, toolbox: createToolbox([]) });
  if (
    planResponse.content !== 'portable plan' ||
    authorization !== 'Bearer smoke-token' ||
    issued() !== 3
  ) {
    throw new Error('OpenAI Responses provider did not run a plan request.');
  }
}
