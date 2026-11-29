import { createToolbox } from 'armorer';
import { Conversation } from 'conversationalist';
import { createOpenRouterProvider, OPENROUTER_BASE_URL, type OpenRouterFetch } from './index.ts';

/**
 * Sends one request through the real OpenAI SDK, aimed at OpenRouter, without reaching the
 * network: the SDK's `fetch` is replaced, and when `outbound` is given the request is also passed
 * to it, so a host's outbound service sees the call.
 */
export async function runRuntimeSmoke(outbound?: OpenRouterFetch): Promise<void> {
  const requests: Array<{ url: string; authorization: string | null; body: unknown }> = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (init?.method !== 'POST') throw new Error('OpenRouter request was not a POST.');
    const request = new Request(input, init);
    requests.push({
      url: request.url,
      authorization: request.headers.get('authorization'),
      body: JSON.parse(await request.clone().text()) as unknown,
    });
    if (outbound !== undefined) await outbound(input, init);
    return Response.json({
      choices: [{ message: { content: 'portable' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.000002 },
    });
  };
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  const response = await createOpenRouterProvider({
    model: 'anthropic/claude-sonnet-4.5',
    apiKey: 'smoke-key',
    fetch,
  })({ conversation, step: 0, toolbox: createToolbox([]) });
  const [request] = requests;
  if (requests.length !== 1 || request === undefined) {
    throw new Error('OpenRouter provider did not construct one request.');
  }
  if (request.url !== `${OPENROUTER_BASE_URL}/chat/completions`) {
    throw new Error(`OpenRouter request went to ${request.url}.`);
  }
  if (request.authorization !== 'Bearer smoke-key') {
    throw new Error('OpenRouter request did not carry the key as a bearer token.');
  }
  if (response.content !== 'portable' || response.usage?.reportedCost !== 0.000002) {
    throw new Error('OpenRouter response was not mapped.');
  }
}
