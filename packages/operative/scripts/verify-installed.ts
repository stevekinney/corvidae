import { $ } from 'bun';
import { join } from 'node:path';
import { catalog } from '../../../package.json';

/** Exercise the standalone loop before installing Weft's optional peer transport. */
export async function verifyInstalledOperative(
  consumer: string,
  specifiers: readonly string[],
): Promise<void> {
  for await (const path of new Bun.Glob('**/node_modules/@a2a-js/sdk/package.json').scan({
    cwd: consumer,
    dot: true,
  })) {
    throw new Error(`The core consumer unexpectedly installed the A2A SDK at ${path}`);
  }
  const separateEntries = new Set([
    '@lostgradient/operative/a2a',
    '@lostgradient/operative/decision-testing',
    '@lostgradient/operative/provider-testing',
  ]);
  const verificationFile = join(consumer, 'verify.mjs');
  await Bun.write(
    verificationFile,
    `
      import { deepStrictEqual, strictEqual } from 'node:assert';
      import { fileURLToPath } from 'node:url';
      import { createAgent, createRunEngine } from '@lostgradient/operative';
      import { assembleBaselineArtifact, createScriptedGenerate, readReproductionArtifact, writeReproductionArtifact } from '@lostgradient/operative/testing';
      import { workflow } from '@lostgradient/weft';
      import { MemoryStorage } from '@lostgradient/weft/storage';
      import { createTool } from 'armorer';
      import { z } from 'zod';
      import { ProviderStopError } from '@lostgradient/operative/provider-kit';

      for (const specifier of ${JSON.stringify(specifiers.filter((entry) => !separateEntries.has(entry)))}) {
        await import(specifier);
      }

      // COR-3029 (H4): a response the loop discards was still billed, and counts toward the run once.
      const billed = { prompt: 10, completion: 5, total: 15 };
      const discarded = await createAgent({
        generate: async () => {
          throw new ProviderStopError({
            provider: 'openai',
            stop: 'content-filter',
            rawStop: 'content_filter',
            usage: billed,
            toolCallCount: 0,
          });
        },
      })
        .run('hello')
        .result();
      strictEqual(discarded.finishReason, 'error', 'a discarded response fails the run');
      deepStrictEqual(
        [discarded.usage.prompt, discarded.usage.completion, discarded.usage.total],
        [10, 5, 15],
        'a discarded response is counted once',
      );

      // COR-3029 (H6): a tool call whose id repeats cannot be answered, so the run fails with an error
      // and no tool of the response runs.
      const ran = [];
      const probe = createTool({
        name: 'probe',
        description: 'Records that it ran',
        input: z.object({}),
        execute: async () => {
          ran.push('probe');
          return 'ok';
        },
      });
      const duplicate = await createAgent({
        tools: { probe },
        generate: createScriptedGenerate([
          {
            kind: 'respond',
            response: {
              content: '',
              toolCalls: [
                { id: 'repeated', name: 'probe', arguments: {} },
                { id: 'repeated', name: 'probe', arguments: {} },
              ],
            },
          },
        ]),
      })
        .run('go')
        .result();
      strictEqual(duplicate.finishReason, 'error', 'a repeated tool-call id fails the run');
      deepStrictEqual(ran, [], 'no tool of a response with a repeated id runs');

      const generate = createScriptedGenerate([
        { kind: 'respond', response: { content: 'installed agent', toolCalls: [] } },
      ]);
      const agent = createAgent({ instructions: 'Reply with the test response.', generate });
      strictEqual((await agent.run('hello').result()).content, 'installed agent');
      generate.assertReceived(0, { tools: [] });

      const artifact = await assembleBaselineArtifact({ randomSeed: 'release-smoke' });
      const artifactPath = fileURLToPath(new URL('./artifacts/reproduction.json', import.meta.url));
      await writeReproductionArtifact(artifact, artifactPath);
      deepStrictEqual(await readReproductionArtifact(artifactPath), artifact);

      const runWorkflow = workflow({ name: 'agentRun' }).execute(async function* (_context, input) {
        return { doubled: input.value * 2 };
      });
      const { engine } = await createRunEngine({ storage: new MemoryStorage(), runWorkflow, recover: false });
      try {
        const handle = await engine.start('agentRun', { value: 21 });
        deepStrictEqual(await handle.result(), { doubled: 42 });
      } finally {
        await engine[Symbol.asyncDispose]();
      }
    `,
  );
  await $`node ${verificationFile}`.cwd(consumer);
  await $`bun ${verificationFile}`.cwd(consumer);

  const testingFile = join(consumer, 'verify-testing.test.ts');
  await Bun.write(
    testingFile,
    `
      import { expect, test } from 'bun:test';
      import { runDecisionModelContract } from '@lostgradient/operative/decision-testing';
      import { runProviderContract } from '@lostgradient/operative/provider-testing';

      test('the installed Bun testing entry points export their contracts', () => {
        expect(typeof runDecisionModelContract).toBe('function');
        expect(typeof runProviderContract).toBe('function');
      });
    `,
  );
  await $`bun ${join(import.meta.dir, '../../../scripts/bun-test.ts')} ${testingFile}`;

  const browserEntry = join(consumer, 'verify-browser.js');
  await Bun.write(
    browserEntry,
    "export { parseStepRowIdentifier } from '@lostgradient/operative';",
  );
  const browser = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
  if (!browser.success || browser.logs.length > 0) {
    throw new Error(browser.logs.map((log) => log.message).join('\n'));
  }

  const sdk = '@a2a-js/sdk@' + catalog['@a2a-js/sdk'];
  await $`npm install --strict-peer-deps --ignore-scripts --no-audit --no-fund ${sdk}`.cwd(
    consumer,
  );
  const peerFile = join(consumer, 'verify-peer.mjs');
  await Bun.write(
    peerFile,
    `
      import { strictEqual } from 'node:assert';
      import { createPeerCallTool } from '@lostgradient/operative/a2a';
      import { createA2APeerClient } from '@lostgradient/weft/a2a';

      const peer = createA2APeerClient({ url: 'https://peer.example' });
      const tool = createPeerCallTool({ name: 'askPeer', description: 'Ask the peer', peer });
      strictEqual(tool.name, 'askPeer');
    `,
  );
  await $`node ${peerFile}`.cwd(consumer);
  await $`bun ${peerFile}`.cwd(consumer);
}
