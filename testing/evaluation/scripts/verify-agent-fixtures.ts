import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runWithHangGuard } from '@lostgradient/testing';
import { resolveNativeNode } from '@lostgradient/testing/node-runtime';

const repository = resolve(import.meta.dir, '../../..');

/** Check the public declarations and runtime of an exact archive in a clean consumer. */
export async function verifyAgentFixtures(archive: string, armorer: string): Promise<void> {
  const consumer = await mkdtemp(join(tmpdir(), 'corvidae-agent-fixture-consumer-'));
  try {
    await Bun.write(
      join(consumer, 'package.json'),
      JSON.stringify({
        name: 'agent-fixture-installed-consumer',
        private: true,
        type: 'module',
        dependencies: { '@lostgradient/agent-fixtures': `file:${archive}`, armorer },
        devDependencies: { '@types/node': '24.13.5' },
      }),
    );
    await run([process.execPath, 'install', '--ignore-scripts'], consumer);
    await Bun.write(
      join(consumer, 'contract.mjs'),
      `
import assert from 'node:assert/strict';
import { createToolbox } from 'armorer';
import { agentScenarioFixtures, matchesAgentScenario } from '@lostgradient/agent-fixtures/scenarios';
import { createScriptedGenerate } from '@lostgradient/agent-fixtures/scripted-generate';
import { createScriptedTool } from '@lostgradient/agent-fixtures/scripted-tool';
const scenario = 'interrupted-tool';
const expected = agentScenarioFixtures[scenario].expected;
assert.equal(matchesAgentScenario(scenario, structuredClone(expected)), true);
assert.equal(matchesAgentScenario(scenario, { ...expected, engine: 'unqualified' }), false);
const generate = createScriptedGenerate([{ kind: 'block', barrier: 'request' }, { kind: 'respond', response: { content: 'offline', toolCalls: [] } }]);
const pending = generate({ step: 0 });
await generate.reached('request');
generate.release('request');
assert.equal((await pending).content, 'offline');
const tool = createScriptedTool('scripted', [{ kind: 'reject', error: new Error('synthetic failure') }]);
const [result] = await createToolbox([tool]).execute([{ id: '1', name: 'scripted', arguments: {} }]);
assert.equal(result.outcome, 'error');
assert.equal((await tool.settled())[0].outcome, 'rejected');
`,
    );
    await Bun.write(
      join(consumer, 'contract.mts'),
      `
import { createToolbox } from 'armorer';
import { agentScenarioFixtures, matchesAgentScenario } from '@lostgradient/agent-fixtures/scenarios';
import { createScriptedGenerate } from '@lostgradient/agent-fixtures/scripted-generate';
import { createScriptedTool } from '@lostgradient/agent-fixtures/scripted-tool';
const expected = agentScenarioFixtures['interrupted-tool'].expected;
void matchesAgentScenario('interrupted-tool', expected);
const generate = createScriptedGenerate<{ step: number }>([{ kind: 'respond', response: { content: '', toolCalls: [] } }]);
const response: string = (await generate({ step: 0 })).content;
const tool = createScriptedTool('fixture', [{ kind: 'resolve', result: response }]);
await createToolbox([tool]).execute([{ id: '1', name: 'fixture', arguments: {} }]);
// @ts-expect-error Only the published scenario keys are accepted.
void matchesAgentScenario('unverified', expected);
// @ts-expect-error The model's call context retains its type.
void generate({ step: 'first' });
`,
    );
    const tsc = join(repository, 'node_modules/typescript/bin/tsc');
    await run(
      [
        process.execPath,
        tsc,
        '--ignoreConfig',
        '--noEmit',
        '--strict',
        '--module',
        'NodeNext',
        '--target',
        'ES2022',
        '--types',
        'node',
        'contract.mts',
      ],
      consumer,
    );
    await run([process.execPath, 'contract.mjs'], consumer);
    const node = await resolveNativeNode();
    const runtime = await run(
      [
        node,
        join(repository, 'scripts/registry-smoke-runtime.ts'),
        repository,
        '@lostgradient/agent-fixtures',
        consumer,
      ],
      consumer,
    );
    assert.equal(runtime.trim(), 'node');
    await run([node, 'contract.mjs'], consumer);
    assert.equal(
      await Bun.file(join(consumer, 'node_modules/@lostgradient/operative/package.json')).exists(),
      false,
    );
    assert.equal(
      await Bun.file(join(consumer, 'node_modules/@lostgradient/weft/package.json')).exists(),
      false,
    );
  } finally {
    await rm(consumer, { recursive: true, force: true });
  }
}

async function run(command: string[], cwd: string): Promise<string> {
  const result = await runWithHangGuard(command, { cwd });
  if (!result.success)
    throw new Error(
      `${command.join(' ')} exited ${result.exitCode}\n${result.stdout.toString()}\n${result.stderr.toString()}`,
    );
  return result.stdout.toString();
}

if (import.meta.main) {
  const [, , archive, armorer] = process.argv;
  if (archive === undefined || armorer === undefined) {
    throw new Error('Pass the agent fixture tarball and its published Armorer version.');
  }
  await verifyAgentFixtures(resolve(archive), armorer);
}
