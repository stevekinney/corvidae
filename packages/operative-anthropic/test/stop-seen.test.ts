/**
 * COR-3232: an unmapped block says whether the response had stated its terminal stop, because only
 * then are the counts beside it the provider's final ones.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { isProviderContractError } from '@lostgradient/operative/provider-kit';

import { createAnthropicProvider, createAnthropicProviderStream } from '../src/index.ts';
import { sdkOver, servingScripts, type MessageScript } from './messages-fake.ts';

const context = () => {
  const conversation = new Conversation();
  conversation.appendUserMessage('Go.');
  return { conversation, step: 0, toolbox: createToolbox([]) };
};

async function stopSeenOf(generate: GenerateFunction) {
  const error = await generate(context()).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(isProviderContractError(error)).toBe(true);
  return (error as { stopSeen: boolean }).stopSeen;
}

const unmapped: MessageScript = {
  content: [{ type: 'mystery' }],
  stopReason: 'end_turn',
  usage: { input: 10, output: 1 },
};

const options = (script: MessageScript) => ({
  model: 'claude-sonnet-4-5',
  client: sdkOver(servingScripts([script])),
});

describe('an unmapped block', () => {
  it('was found in a whole response that stated its stop', async () => {
    expect(await stopSeenOf(createAnthropicProvider(options(unmapped)))).toBe(true);
  });

  it.each([
    { stream: 'that stated its stop', noTerminal: false, seen: true },
    { stream: 'cut off before one', noTerminal: true, seen: false },
  ])('says so of a stream $stream', async ({ noTerminal, seen }) => {
    const generate = withStreaming(
      createAnthropicProviderStream(options({ ...unmapped, noTerminal })),
    );
    expect(await stopSeenOf(generate)).toBe(seen);
  });
});
