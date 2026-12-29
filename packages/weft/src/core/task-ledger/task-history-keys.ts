import { storageKeys, type Storage } from '@lostgradient/storage';
import { taskAttemptPrefix } from './task-attempt-keys.ts';
import { taskResultDeliveryKey } from './task-result-delivery.ts';

/**
 * The rows kept beside the task `operationId`: its attempts and the log of the answers to it. They
 * tell of that one task, so whatever removes or replaces its record deletes them in the same batch.
 */
export async function taskHistoryKeys(storage: Storage, operationId: string): Promise<string[]> {
  const keys = [taskResultDeliveryKey(operationId)];
  for await (const key of storageKeys(storage, taskAttemptPrefix(operationId))) keys.push(key);
  return keys;
}
