import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

import { activityInfo, heartbeat } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/client';

import { agentStep } from './activity';
import {
  unknownProviderOutcome,
  type OperationRequest,
  type ProviderReceipt,
} from './failure-contract';

interface Attempt {
  readonly operationId: string;
  readonly activityId: string;
  readonly attempt: number;
  readonly runId: string;
}

interface ProviderJournal {
  readonly attempts: Attempt[];
  readonly effects: ProviderReceipt[];
}

export function providerJournal(path: string): ProviderJournal {
  return JSON.parse(readFileSync(path, 'utf8')) as ProviderJournal;
}

function saveJournal(path: string, journal: ProviderJournal): void {
  writeFileSync(path, JSON.stringify(journal), { flush: true });
}

export function initializeProviderJournal(path: string): void {
  saveJournal(path, { attempts: [], effects: [] });
}

export function operationActivity(path: string, crashAfterEffect: boolean) {
  return async function performOperation(request: OperationRequest): Promise<ProviderReceipt> {
    const { activityId, attempt, workflowExecution } = activityInfo();
    assert(workflowExecution);
    const journal = providerJournal(path);
    journal.attempts.push({
      operationId: request.id,
      activityId,
      attempt,
      runId: workflowExecution.runId,
    });
    saveJournal(path, journal);
    heartbeat();

    const receipt = { operationId: request.id, receiptId: `receipt/${request.id}` };
    await agentStep({ value: request.id }, () => {
      const exists = journal.effects.some(({ operationId }) => operationId === request.id);
      if (!exists) {
        journal.effects.push(receipt);
        saveJournal(path, journal);
      }
    });
    if (crashAfterEffect) process.kill(process.pid, 'SIGKILL');
    if (request.policy === 'require-reconciliation') {
      throw ApplicationFailure.nonRetryable(
        'The provider accepted the request and then stopped reporting its outcome.',
        unknownProviderOutcome,
      );
    }
    const observed = providerJournal(path).effects.find(
      ({ operationId }) => operationId === request.id,
    );
    assert(observed, 'The provider did not record the receipt.');
    return observed;
  };
}
