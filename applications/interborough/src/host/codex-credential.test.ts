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
