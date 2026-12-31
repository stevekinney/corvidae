/**
 * Who may read and manage the deployment's agent definitions (COR-1526): one predicate, so every
 * surface that discloses a definition answers by the same rule.
 *
 * An agent file has no owner field, so every persisted agent belongs to the deployment's owner of
 * record, and the rule is the owner predicate's (`owner-predicate.ts`) over that owner: the owner
 * of the deployment's agents, or a caller holding the operator scope. A definition is invisible to
 * a caller who fails it, in the same words as one that does not exist.
 *
 * @module agent-access
 */

import type { Principal } from '@lostgradient/backchannel';

import { ownerOrLocal } from '../owner-of-record.ts';
import type { BureauScope } from './bureau-scopes.ts';
import type { BureauOwnershipHost } from './owner-predicate.ts';
import type { WorkspaceMembership } from './workspace-principal.ts';

/** The owner every agent belongs to, whether or not a directory is configured. */
export const DEPLOYMENT_AGENT_OWNER = ownerOrLocal(undefined);

/** Whether a workspace's member may edit its agents: a person who manages the workspace. */
function memberMayEditAgents(workspace: WorkspaceMembership): boolean {
  return (
    workspace.actorKind !== 'service' &&
    workspace.capabilities.includes('workspace:use') &&
    workspace.capabilities.includes('workspace:manage')
  );
}

/**
 * Whether `principal`, a member of the host's workspace, may edit its agents. An operation the host
 * contributes asks this, so it needs exactly the right that saving an agent needs.
 */
export function mayEditAgents(principal: Principal): boolean {
  const workspace = principal.method === 'unauthenticated' ? undefined : principal.workspace;
  return workspace !== undefined && memberMayEditAgents(workspace);
}

/** Whether `principal` may use `operatorScope` on the deployment's agents. */
export function mayAccessAgents(
  ownership: BureauOwnershipHost['ownership'],
  principal: Principal,
  operatorScope: BureauScope,
): boolean {
  const workspace = principal.method === 'unauthenticated' ? undefined : principal.workspace;
  if (workspace !== undefined) {
    return (
      principal.method !== 'unauthenticated' &&
      workspace.actorKind !== 'service' &&
      workspace.capabilities.includes('workspace:use') &&
      (operatorScope === 'bureau.agents:read' ||
        (operatorScope === 'bureau.agents:write' && memberMayEditAgents(workspace)))
    );
  }
  return ownership.mayAccess({
    principal,
    resourceOwner: DEPLOYMENT_AGENT_OWNER,
    operatorScope,
  });
}
