/** The shared provider contract, run against the OpenRouter definition. */
import type { OpenAIChatCompletionCreateRequest } from '@lostgradient/operative-openai';
import {
  createMockOpenAIClient,
  createMockOpenAIStreamingClient,
  openAIStreamTextChunks,
  openAITextResponse,
} from '@lostgradient/operative-openai/testing';
import { runProviderContract } from '@lostgradient/operative/provider-testing';

import { createOpenRouterDefinition, openRouterSeedRows } from '../src/index.ts';

const rows = openRouterSeedRows();
const [first] = rows;
if (first === undefined) throw new Error('the seed has no rows');

runProviderContract<OpenAIChatCompletionCreateRequest>({
  definition: createOpenRouterDefinition({ rows }),
  createMockClient(shape) {
    const mock =
      shape === 'stream'
        ? createMockOpenAIStreamingClient([openAIStreamTextChunks])
        : createMockOpenAIClient([openAITextResponse]);
    return { client: mock, calls: mock._calls };
  },
  fixtures: {
    name: 'openrouter',
    rows,
    model: first.model,
    unknownModel: 'nobody/model-that-is-not-in-the-seed',
    text: 'Hello from OpenAI!',
    readModel: (call) => call['model'],
    readMaximumTokens: (call) => call['max_tokens'],
    readToolNames: (call) =>
      (call['tools'] as Array<{ function: { name: string } }> | undefined)?.map(
        (tool) => tool.function.name,
      ),
  },
});
