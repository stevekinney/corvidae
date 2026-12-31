import { $ } from 'bun';
import { join } from 'node:path';
import { catalogs } from '../../../package.json';

/**
 * Runs the installed package on Node and Bun without the network: a supplied client, then the
 * Google SDK the package depends on, against a server on this machine.
 */
export async function verifyInstalledGemini(consumer: string): Promise<void> {
  // The connection replaces a method of this exact SDK release, so a range would not do.
  const expected = catalogs['operative-gemini']['@google/genai'];
  const sdk = (await Bun.file(
    join(consumer, 'node_modules/@google/genai/package.json'),
  ).json()) as { version: string };
  if (sdk.version !== expected) {
    throw new Error(`Expected @google/genai ${expected}, installed ${sdk.version}`);
  }

  const runtime = join(consumer, 'verify-gemini.mjs');
  await Bun.write(
    runtime,
    `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    import { createToolbox } from 'armorer';
    import { Conversation } from 'conversationalist';
    import { createGeminiProvider, geminiRows } from '@lostgradient/operative-gemini';
    import { createGeminiConnection } from '@lostgradient/operative-gemini/connection';
    import { createMockGeminiModel, geminiTextResponse } from '@lostgradient/operative-gemini/testing';

    const model = 'gemini-2.5-flash';
    assert.ok(geminiRows().length > 0);
    assert.equal(typeof createGeminiConnection, 'function');
    const conversation = new Conversation();
    conversation.appendUserMessage('Hello');
    const context = { conversation, step: 0, toolbox: createToolbox([]) };
    const text = geminiTextResponse.candidates[0].content.parts[0].text;

    const client = createMockGeminiModel([geminiTextResponse]);
    const supplied = await createGeminiProvider({ model, client })(context);
    assert.equal(supplied.content, text);
    assert.equal(client._calls.length, 1);

    const requests = [];
    const server = createServer((request, response) => {
      requests.push({ method: request.method, path: request.url, key: request.headers['x-goog-api-key'] });
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(geminiTextResponse));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const baseURL = 'http://127.0.0.1:' + server.address().port;
      const answered = await createGeminiProvider({ model, apiKey: 'offline', baseURL })(context);
      assert.equal(answered.content, text);
      assert.deepEqual(requests, [
        { method: 'POST', path: '/v1beta/models/' + model + ':generateContent', key: 'offline' },
      ]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  `,
  );
  await $`node ${runtime}`.cwd(consumer);
  await $`bun ${runtime}`.cwd(consumer);
}
