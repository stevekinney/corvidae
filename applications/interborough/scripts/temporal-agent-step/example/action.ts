import { digestMediatedAction, type MediatedAction } from '@lostgradient/operative';
import { canonicalJson } from 'sempiternal-web';

import {
  approvalDefinition,
  approvedActionTarget,
  approvedActionVersion,
  type ApprovalSubject,
} from './approval-contract';

/**
 * The one description of an approved call. The approval request and the dispatch both digest it, so
 * a decision can only authorize the bytes that are sent. A host takes the context from its own
 * authenticated records; these values are synthetic.
 */
export function mediatedAction(subject: ApprovalSubject): MediatedAction {
  return {
    operationId: subject.operationId,
    target: approvedActionTarget,
    actionVersion: approvedActionVersion,
    parameters: canonicalJson({ tool: subject.toolName, arguments: subject.arguments }),
    provider: 'example-provider',
    model: 'example-model',
    approvalId: subject.approvalId,
    context: {
      principalId: 'example-principal',
      tenantId: 'example-tenant',
      ownerId: 'example-owner',
      authorizationRevision: '1',
      capabilitiesRevision: '1',
      audience: 'operator',
      agentId: approvalDefinition,
      runId: subject.runId,
      toolboxRevision: '1',
      toolDefinitionRevision: '1',
      policyRevision: '1',
      approvalRevision: String(subject.revision),
    },
  };
}

export function actionDigest(subject: ApprovalSubject): string {
  return digestMediatedAction(mediatedAction(subject));
}
