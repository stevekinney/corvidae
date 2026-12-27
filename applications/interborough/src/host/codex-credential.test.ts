import { expect, test } from 'bun:test';

import type { ChatgptPlan } from './chatgpt-plan.ts';
import { installedConnections, lentPlan } from './codex-connections.test-support.ts';
import { createCodexHost } from './codex-host.ts';

test('Codex changes from ChatGPT billing to a saved key only after sign-out', async () => {
  let plan: Awaited<ReturnType<ChatgptPlan['status']>> = {
    available: true,
    pending: false,
    signedIn: true,
    planUse: 'granted',
    models: [],
  };
  const codex = createCodexHost({
    home: '/codex-test',
    enabled: () => true,
    plan: {
      ...lentPlan,
      status: async () => plan,
      accessToken: async () => 'fixture-plan-token',
    },
    readOpenAIKey: async () => 'fixture-api-key',
    connections: installedConnections(),
    bureau: () => undefined,
  });

  expect(await codex.status()).toMatchObject({ billing: 'plan-token' });
  plan = { ...plan, signedIn: false };
  expect(await codex.status()).toMatchObject({ billing: undefined, planNeedsAttention: true });
  plan = { ...plan, planUse: 'not_granted' };
  expect(await codex.status()).toMatchObject({ billing: undefined });
  // An expired sign-in names no plan use, and is not a sign-out either.
  plan = { available: true, pending: false, signedIn: false, expired: true, models: [] };
  expect(await codex.status()).toMatchObject({ billing: undefined, planNeedsAttention: true });
  plan = { available: true, pending: false, signedIn: false, models: [] };
  expect(await codex.status()).toMatchObject({ billing: 'api-key' });
});

test('saving the key chooses it only with no ChatGPT plan to run on (COR-3257)', async () => {
  let plan: Awaited<ReturnType<ChatgptPlan['status']>> = {
    available: true,
    pending: false,
    signedIn: true,
    models: [],
  };
  const connections = installedConnections();
  const codex = createCodexHost({
    home: '/codex-test',
    enabled: () => true,
    plan: { ...lentPlan, status: async () => plan, accessToken: async () => 'fixture-plan-token' },
    readOpenAIKey: async () => 'fixture-api-key',
    connections,
    bureau: () => undefined,
  });
  const chosen = async () => {
    const read = await connections.state.read();
    return read.state.selections.has('connection-key');
  };

  await codex.keyChanged();
  expect(await chosen()).toBe(false);
  plan = { ...plan, signedIn: false, expired: true };
  await codex.keyChanged();
  expect(await chosen()).toBe(false);
  plan = { available: true, pending: false, signedIn: false, models: [] };
  await codex.keyChanged();
  expect(await chosen()).toBe(true);
});
