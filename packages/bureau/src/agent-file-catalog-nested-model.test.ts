/**
 * COR-2861 — a model name that holds a second `/`, as OpenRouter's do (`anthropic/claude-sonnet-4.5`
 * behind the provider `openrouter`): an agent file naming it resolves, and a run's pin of it
 * resolves again after a restart. A reference splits on its first `/`, so the rest is the model.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { type BackendDescriptor } from '@lostgradient/operative';

import { readFileAgentBinding } from './agent-file-catalog';
import { createAgentSnapshotStore } from './agent-snapshot-store';
import {
  type AgentFileFixture,
  agentFileText,
  createAgentFileFixture,
} from './testing/agent-file-fixtures.test-support';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

const REFERENCE = 'openrouter/anthropic/claude-sonnet-4.5';

const [template] = createVendorCatalog().descriptors.filter(
  (row) => row.provider === 'anthropic' && row.lifecycle !== 'retired',
);
const nestedRow = {
  ...template,
  provider: 'openrouter',
  model: 'anthropic/claude-sonnet-4.5',
  aliases: [],
} as BackendDescriptor;
const descriptors = [...createVendorCatalog().descriptors, nestedRow];

const fixtures: AgentFileFixture[] = [];

async function start(options?: Parameters<typeof createAgentFileFixture>[0]) {
  const fixture = await createAgentFileFixture({ watch: false, descriptors, ...options });
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.dispose();
});

describe('a model reference with a second slash (COR-2861)', () => {
  it('resolves an agent file that names it to the provider and its model', async () => {
    const fixture = await start();
    await fixture.put('router.md', agentFileText({ name: 'Router', model: REFERENCE }));
    await fixture.catalog.refresh();
    const listing = fixture.catalog.list().find((entry) => entry.id === 'router');
    expect(listing).toMatchObject({ state: 'ready' });
    const binding = readFileAgentBinding(fixture.catalog.find('router')!)!;
    expect(binding.resolvedModel).toBe(REFERENCE);
    expect(fixture.generated.at(-1)).toMatchObject({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4.5',
    });
  });

  it('resolves a run’s pin of it again after a restart', async () => {
    const before = await start();
    await before.put('router.md', agentFileText({ name: 'Router', model: REFERENCE }));
    await before.catalog.refresh();
    const binding = readFileAgentBinding(before.catalog.find('router')!)!;
    const snapshots = createAgentSnapshotStore({ nowISO: () => '2026-11-29T00:00:00.000Z' });
    await snapshots.recordRun(binding, 'run-1');
    const snapshot = (await snapshots.load('router', binding.hash))!;
    const reference = await snapshots.reference('run-1');
    const pin = reference?.resolvedModel;
    expect(pin).toBe(REFERENCE);

    const after = await start({ directory: before.directory });
    const rebuilt = after.catalog.agentFromSnapshot(snapshot, 1, pin);
    expect(readFileAgentBinding(rebuilt)?.resolvedModel).toBe(REFERENCE);
    expect(after.generated.at(-1)).toMatchObject({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4.5',
    });
  });
});
