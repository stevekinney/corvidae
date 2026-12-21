import { sha256HexSync } from '@lostgradient/cryptography';
import {
  storageConditionalBatch,
  type BatchOperation,
  type ConditionalBatchCondition,
  type Storage,
} from '@lostgradient/storage';

const families = ['consent', 'code', 'access', 'device', 'refresh'] as const;
const decoder = new TextDecoder();
const record = (bytes: Uint8Array): Record<string, unknown> => {
  const value: unknown = JSON.parse(decoder.decode(bytes));
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid OAuth cleanup record');
  return value as Record<string, unknown>;
};

/** One bounded traversal page; the cursor resumes after the last examined key. */
export type OAuthCleanupOptions = {
  /** Maximum records examined, including records retained for replay protection. */
  maximumEntries: number;
  /** Opaque continuation from a previous page; omit to begin another complete sweep. */
  cursor?: string;
};

/** Actual deletions may include a device request's matching user-code pointer. */
export type OAuthCleanupResult = {
  /** Primary records examined, never greater than maximumEntries. */
  scanned: number;
  /** Storage records deleted by successful conditional batches. */
  deleted: number;
  /** Present when another page is needed; absence completes this sweep. */
  cursor?: string;
};

function resume(cursor: string | undefined): [number, string] {
  if (cursor === undefined) return [0, ''];
  let value: unknown;
  try {
    value = JSON.parse(cursor);
  } catch {
    throw new TypeError('Invalid OAuth cleanup cursor');
  }
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !Number.isSafeInteger(value[0]) ||
    value[0] < 0 ||
    value[0] >= families.length ||
    typeof value[1] !== 'string' ||
    !new RegExp(`^oauth:${families[value[0]]}:[a-f0-9]{64}$`).test(value[1])
  )
    throw new TypeError('Invalid OAuth cleanup cursor');
  return [value[0] as number, value[1]];
}

/** Internal storage cleanup, preserving active-family refresh replay evidence and grant tombstones. */
export async function purgeExpiredOAuthRecords(
  storage: Storage,
  options: OAuthCleanupOptions,
): Promise<OAuthCleanupResult> {
  const maximumEntries = options.maximumEntries;
  const [firstFamily, after] = resume(options.cursor);
  if (!Number.isSafeInteger(maximumEntries) || maximumEntries <= 0)
    throw new TypeError('Invalid OAuth cleanup page size');
  const cutoff = Date.now();
  let scanned = 0;
  let deleted = 0;
  for (let family = firstFamily; family < families.length; family++) {
    const kind = families[family]!;
    for await (const [key, bytes] of storage.scan(`oauth:${kind}:`, {
      limit: maximumEntries - scanned,
      ...(family === firstFamily && after ? { gt: after } : {}),
    })) {
      scanned++;
      const value = record(bytes);
      if (typeof value['expiresAt'] !== 'number' || !Number.isFinite(value['expiresAt']))
        throw new Error('Invalid OAuth cleanup expiration');
      if (value['expiresAt'] <= cutoff) {
        const conditions: ConditionalBatchCondition[] = [{ key, expectedValue: bytes }];
        const operations: BatchOperation[] = [{ type: 'delete', key }];
        let retained = false;
        if (kind === 'refresh') {
          if (typeof value['grantId'] !== 'string' || typeof value['spent'] !== 'boolean')
            throw new Error('Invalid OAuth cleanup refresh');
          const grantKey = `oauth:grant:${sha256HexSync(value['grantId'])}`;
          const grantBytes = await storage.get(grantKey);
          const grant = grantBytes ? record(grantBytes) : null;
          if (grant && typeof grant['active'] !== 'boolean')
            throw new Error('Invalid OAuth cleanup grant');
          retained = value['spent'] && grant?.['active'] === true;
          conditions.push({ key: grantKey, expectedValue: grantBytes });
        }
        if (kind === 'device') {
          const pointerKey = value['userCodeKey'];
          if (typeof pointerKey !== 'string' || !/^oauth:user-code:[a-f0-9]{64}$/.test(pointerKey))
            throw new Error('Invalid OAuth cleanup device pointer');
          const pointerBytes = await storage.get(pointerKey);
          if (pointerBytes && record(pointerBytes)['deviceKey'] === key) {
            conditions.push({ key: pointerKey, expectedValue: pointerBytes });
            operations.push({ type: 'delete', key: pointerKey });
          }
        }
        if (!retained && (await storageConditionalBatch(storage, conditions, operations)))
          deleted += operations.length;
      }
      if (scanned === maximumEntries)
        return { scanned, deleted, cursor: JSON.stringify([family, key]) };
    }
  }
  return { scanned, deleted };
}
