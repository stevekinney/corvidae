import { $ } from 'bun';
import { join, resolve } from 'node:path';
import { catalog } from '../../../package.json';
import { peerDependencies } from '../package.json';

/** Verify the injected-client path without the optional SDK, then install it for the default client. */
export async function verifyInstalledAnthropic(consumer: string): Promise<void> {
  const runtime = join(consumer, 'verify-anthropic.mjs');
  await Bun.write(
    runtime,
    `
    import assert from 'node:assert/strict';
    import { createToolbox } from 'armorer';
    import { Conversation } from 'conversationalist';
    import { ProviderStopError } from '@lostgradient/operative/provider-kit';
    import {
      createAnthropicProvider, createAnthropicProviderStream, anthropicRows,
    } from '@lostgradient/operative-anthropic';
    import {
      anthropicStreamToolUseEvents, anthropicTextResponse, createMockAnthropicClient,
      createMockAnthropicStreamingClient,
    } from '@lostgradient/operative-anthropic/testing';

    const model = 'claude-sonnet-5';
    assert.ok(anthropicRows().length > 0);
    const signal = new AbortController().signal;
    const context = { conversation: new Conversation(), step: 0, toolbox: createToolbox([]), signal };
    const client = createMockAnthropicStreamingClient([anthropicStreamToolUseEvents]);
    const generate = createAnthropicProviderStream({ model, client });
    const result = await generate({
      ...context, streaming: { update() {}, messageId: 'message-1' },
    });
    assert.deepEqual(result.toolCalls, [
      { id: 'toolu_01', name: 'get_weather', arguments: { location: 'San Francisco' } },
    ]);
    assert.equal(client._requestOptions[0].signal, signal);
    assert.equal(Object.hasOwn(client._calls[0], 'signal'), false);

    const capped = createMockAnthropicClient([{ ...anthropicTextResponse, stop_reason: 'max_tokens' }]);
    await assert.rejects(
      createAnthropicProvider({ model, client: capped })(context),
      error => error instanceof ProviderStopError && error.stop === 'output-limit',
    );
  `,
  );
  await $`node ${runtime}`.cwd(consumer);
  await $`bun ${runtime}`.cwd(consumer);
  const browser = join(consumer, 'browser.mjs');
  await Bun.write(browser, "export * from '@lostgradient/operative-anthropic';");
  const bundle = await Bun.build({ entrypoints: [browser], target: 'browser' });
  if (!bundle.success || bundle.logs.length > 0) {
    throw new Error(bundle.logs.map((log) => log.message).join('\n'));
  }

  const sdk = '@anthropic-ai/sdk@' + peerDependencies['@anthropic-ai/sdk'];
  await $`npm install --strict-peer-deps --ignore-scripts --no-audit --no-fund ${sdk} ${`@types/bun@${catalog['@types/bun']}`} ${`@types/node@${catalog['@types/node']}`}`.cwd(
    consumer,
  );
  const defaultClient = join(consumer, 'default-client.mjs');
  await Bun.write(
    defaultClient,
    `
    import assert from 'node:assert/strict';
    import { createAnthropicSdkClient, isAnthropicClient } from '@lostgradient/operative-anthropic';
    import { fromAnthropicMessages } from 'conversationalist';
    import { toAnthropicMessagesForSdk } from 'conversationalist/adapters/anthropic/sdk';
    const client = createAnthropicSdkClient({ apiKey: 'offline' }, isAnthropicClient);
    assert.equal(typeof client.messages.create, 'function');
    assert.deepEqual(
      toAnthropicMessagesForSdk(fromAnthropicMessages({ messages: [{ role: 'user', content: 'hello' }] })).messages,
      [{ role: 'user', content: 'hello' }],
    );
  `,
  );
  await $`node ${defaultClient}`.cwd(consumer);
  await $`bun ${defaultClient}`.cwd(consumer);

  const types = join(consumer, 'verify-anthropic.ts');
  await Bun.write(
    types,
    `
    import Anthropic from '@anthropic-ai/sdk';
    import { createAnthropicProvider, createAnthropicProviderStream } from '@lostgradient/operative-anthropic';
    import { fromAnthropicMessages } from 'conversationalist';
    import { toAnthropicMessagesForSdk } from 'conversationalist/adapters/anthropic/sdk';
    import type { MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources/messages';
    import { createMockAnthropicClient } from '@lostgradient/operative-anthropic/testing';
    const model = 'claude-sonnet-5';
    const client = new Anthropic({ apiKey: 'offline' });
    const converted = toAnthropicMessagesForSdk(fromAnthropicMessages({ messages: [{ role: 'user', content: 'hello' }] }));
    const request = {
      model, max_tokens: 32, messages: converted.messages,
      ...(converted.system === undefined ? {} : { system: converted.system }),
    } satisfies MessageCreateParamsNonStreaming;
    void request;
    createAnthropicProviderStream({ model, client });
    createAnthropicProvider({ model, client: createMockAnthropicClient([]) });
  `,
  );
  const tsc = resolve(import.meta.dir, '../../../node_modules/typescript/bin/tsc');
  await $`bun ${tsc} --strict --noEmit --module NodeNext --lib ESNext,DOM,DOM.Iterable ${types}`.cwd(
    consumer,
  );
}
