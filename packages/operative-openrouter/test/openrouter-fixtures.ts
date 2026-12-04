import type {
  OpenRouterChatCompletion,
  OpenRouterChatCompletionChunk,
} from '../src/openrouter-types.ts';

/**
 * A completion shaped as OpenRouter returns it for a prompt-cached request: the usage carries the
 * cached and cache-write breakdown and the cost in US dollars.
 */
export const openRouterCachedResponse: OpenRouterChatCompletion = {
  id: 'gen-1',
  choices: [
    { message: { role: 'assistant', content: 'Hello from OpenRouter!' }, finish_reason: 'stop' },
  ],
  usage: {
    prompt_tokens: 100,
    completion_tokens: 20,
    total_tokens: 120,
    cost: 0.00123,
    prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 },
  },
} as unknown as OpenRouterChatCompletion;

/** A completion whose usage reports only token counts: no cache breakdown and no cost. */
export const openRouterPlainResponse: OpenRouterChatCompletion = {
  id: 'gen-plain',
  model: 'anthropic/claude-sonnet-4.5',
  provider: 'Anthropic',
  choices: [{ message: { content: 'Hello from OpenRouter!' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

/** A reasoning model cut off by a one-token limit: no content, `finish_reason: "length"`. */
export const openRouterLengthResponse: OpenRouterChatCompletion = {
  choices: [
    {
      message: { role: 'assistant', content: '', reasoning: 'Let me think' },
      finish_reason: 'length',
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13, cost: 0.00001 },
} as unknown as OpenRouterChatCompletion;

/**
 * A stream whose last chunk carries both the finish reason and the usage: OpenRouter reports
 * usage on a chunk with a non-empty `choices` array, never on a separate empty one.
 */
export const openRouterStreamCachedChunks: OpenRouterChatCompletionChunk[] = [
  { choices: [{ delta: { role: 'assistant', content: 'Hello ' }, finish_reason: null }] },
  { choices: [{ delta: { content: 'from OpenRouter!' }, finish_reason: null }] },
  {
    choices: [{ delta: { content: '' }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 20,
      total_tokens: 120,
      cost: 0.00123,
      prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 },
    },
  },
];

/** A stream whose usage reports only token counts. */
export const openRouterStreamPlainChunks: OpenRouterChatCompletionChunk[] = [
  {
    id: 'gen-stream',
    model: 'anthropic/claude-sonnet-4.5',
    provider: 'Anthropic',
    choices: [{ delta: { content: 'Hello from OpenRouter!' }, finish_reason: null }],
  },
  {
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  },
];

/** A stream that ends in the one-token-limit case: reasoning deltas, no content. */
export const openRouterStreamLengthChunks: OpenRouterChatCompletionChunk[] = [
  { choices: [{ delta: { reasoning: 'Let me ' }, finish_reason: null }] },
  {
    choices: [{ delta: { reasoning: 'think' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13, cost: 0.00001 },
  },
] as unknown as OpenRouterChatCompletionChunk[];
