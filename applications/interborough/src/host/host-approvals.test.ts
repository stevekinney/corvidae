/**
 * Who answers for work an API key began, as the host's workspace says it: a person who manages it.
 * The whole path, with real sign-ins, is in `host-a2a-approvals.test.ts`.
 */
import type { Principal } from '@lostgradient/backchannel';
import type { WorkspaceMembership } from '@lostgradient/bureau';
import { describe, expect, it } from 'bun:test';

import { createHostApprovals } from './host-approvals.ts';

const manager: WorkspaceMembership = {
  version: 1,
  workspaceId: 'home',
  actorId: 'admin',
  actorKind: 'user',
  owner: 'owner:admin',
  membershipRevision: 'revision-1',
  capabilities: ['workspace:use', 'workspace:manage'],
};

const signedIn = (method: string): Principal =>
  ({ method, subject: 'admin', scopes: [], hasScope: () => false }) as unknown as Principal;

async function mayAnswer(principal: Principal, member: WorkspaceMembership | null = manager) {
  const { authority } = createHostApprovals({
    bureau: () => undefined,
    workspace: {
      workspaceId: 'home',
      resolveMembership: async () => member,
      resolveOwnerMembership: async () => member,
    },
    a2aAgents: undefined,
    hasUsableA2aKey: async () => true,
    notifiedOwner: undefined,
    warn: undefined,
  });
  const answer = await authority({
    owner: 'api-key:a2a',
    runId: 'run-1',
    agentName: 'payer',
    startedBy: 'api-key',
  });
  if (typeof answer !== 'object') throw new Error('The host names nobody who answers');
  return answer.mayAnswer(principal);
}

describe('who answers for work a key began', () => {
  it('is a person who manages the workspace', async () => {
    expect(await mayAnswer(signedIn('session'))).toBe(true);
  });

  for (const method of ['api-key', 'connector-token', 'unauthenticated']) {
    it(`is not a caller with the method ${method}, whose membership manages it too`, async () => {
      expect(await mayAnswer(signedIn(method))).toBe(false);
    });
  }

  it('is not a service that manages it', async () => {
    expect(await mayAnswer(signedIn('session'), { ...manager, actorKind: 'service' })).toBe(false);
  });

  it('is not a member of another workspace, one who does not manage it, or nobody', async () => {
    for (const member of [
      { ...manager, workspaceId: 'elsewhere' },
      { ...manager, capabilities: ['workspace:use'] as const },
      null,
    ]) {
      expect(await mayAnswer(signedIn('session'), member)).toBe(false);
    }
  });
});
