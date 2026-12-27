/** The host's facts about its Codex connections, for a test that only asks a host what it reports. */
import type { CredentialStore } from '@lostgradient/chatgpt-sign-in';
import { createCredentialEligibilityStore } from '@lostgradient/host-eligibility';

import type { CodexConnectionFacts, CodexPlan } from './codex-connections.ts';

/** An installed home whose eligibility record is held in memory and starts empty. */
export function installedConnections(): CodexConnectionFacts {
  const values = new Map<string, { value: unknown; revision: string }>();
  let writes = 0;
  const store: Pick<CredentialStore, 'read' | 'write'> = {
    async read(key) {
      const held = values.get(key);
      return held === undefined ? undefined : structuredClone(held);
    },
    async write(key, value, expected) {
      if (values.get(key)?.revision !== expected) return { ok: false, reason: 'conflict' };
      writes += 1;
      values.set(key, { value: structuredClone(value), revision: String(writes) });
      return { ok: true, revision: String(writes) };
    },
  };
  return {
    planId: 'connection-plan',
    keyId: 'connection-key',
    principal: 'anonymous:local',
    workspace: 'deployment-1',
    environment: 'user-installation',
    localCredentialStorage: true,
    state: createCredentialEligibilityStore(store),
  };
}

/** The part of the plan Codex reads that a status-only fixture leaves out. */
export const lentPlan: Pick<CodexPlan, 'revision' | 'lentIdentity'> = {
  revision: () => 0,
  lentIdentity: async () => ({ accountId: 'account-1', label: 'label-1' }),
};
