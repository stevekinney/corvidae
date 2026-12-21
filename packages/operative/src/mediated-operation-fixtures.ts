import { APPROVAL_BINDING_VERSION } from 'armorer';

import {
  digestMediatedAction,
  type MediatedAction,
  type MediatedApproval,
  type MediatedRouting,
} from './mediated-operation';

/** An exact routing with distinct opaque identifiers, for tests of a host's approval integration. */
export function exampleMediatedRouting(overrides: Partial<MediatedRouting> = {}): MediatedRouting {
  return {
    version: 1,
    connectionId: 'connection/personal',
    connectionRevision: 7,
    fundingSource: 'funding/plan',
    billingRoute: 'billing/subscription',
    actorId: 'actor/person',
    connectionOwnerId: 'owner/person',
    authorizationScope: 'scope/workspace',
    permissionRevision: 'permissions/3',
    executionAuthority: 'authority/local',
    ...overrides,
  };
}

/** An exact action with its approval context. It carries routing unless `routing` is `undefined`. */
export function exampleMediatedAction(
  operationId: string,
  overrides: Partial<MediatedAction> = {},
): MediatedAction {
  return {
    operationId,
    target: 'project/one',
    parameters: '{"quantity":2}',
    actionVersion: '1',
    provider: 'provider',
    model: 'model',
    approvalId: 'approval-' + operationId,
    context: {
      principalId: 'principal',
      tenantId: 'workspace',
      ownerId: 'owner',
      authorizationRevision: 'grants/1',
      capabilitiesRevision: 'capabilities/1',
      audience: 'tenant',
      agentId: 'agent',
      runId: 'run',
      toolboxRevision: 'tools/1',
      toolDefinitionRevision: 'tool/1',
      policyRevision: 'policy/1',
      approvalRevision: 'review/2',
    },
    routing: exampleMediatedRouting(),
    ...overrides,
  };
}

/** The approval an operation owner would return for exactly this action. */
export function exampleMediatedApproval(bound: MediatedAction, expiresAt = 50): MediatedApproval {
  return {
    approvalId: bound.approvalId,
    actionDigest: digestMediatedAction(bound),
    binding: {
      ...bound.context,
      version: APPROVAL_BINDING_VERSION,
      issuedAt: 0,
      expiresAt,
      nonce: bound.approvalId,
      replayScope: bound.context.tenantId,
    },
  };
}
