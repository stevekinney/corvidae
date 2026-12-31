import { readRunWorkspaceAuthority } from 'armorer';
/**
 * Where hooks, their deliveries, and their sealed signing secrets are kept (COR-1939): records in
 * Bureau's key-value store, each written by compare-and-swap so two writers never both win a
 * revision.
 *
 * @module hook-store
 */

import type { EncryptedValue } from '@lostgradient/cryptography';
import type {
  ConditionalTextValueStore,
  TextValueStoreBatchOperation,
} from '@lostgradient/storage';

import { isRunStarter } from '../run-starter.ts';
import { type AnswerEncryptionKeys, openSealedAnswer, sealValue } from '../secret-answers.ts';
import {
  HookError,
  type HookAction,
  type HookDeclaredBy,
  type HookDeliveryRecord,
  type HookRecord,
  type HookScope,
  type HookSecretStore,
} from './hook-types.ts';

/** Every hook record's key starts with this. */
export const HOOK_KEY_PREFIX = 'bureau-hook:v1:';

/** Every delivery record's key starts with this. */
export const HOOK_DELIVERY_KEY_PREFIX = 'bureau-hook-delivery:v1:';

/**
 * Every pending delivery has a key here, named for its id, written in the same conditional batch as
 * its record and removed in the one that settles it, so resume lists these keys and never reads a
 * settled record (COR-1943). The value is empty.
 */
export const HOOK_DELIVERY_PENDING_KEY_PREFIX = 'bureau-hook-delivery-pending:v1:';

/**
 * Present once every delivery record written before the pending index existed (COR-1939, PR #797)
 * has been indexed, so the one scan that does it runs once per store (COR-1943).
 */
export const HOOK_DELIVERY_INDEX_BUILT_KEY = 'bureau-hook-delivery-index-built:v1';

/** Every sealed signing secret the default {@link HookSecretStore} keeps has a key starting with this. */
export const HOOK_SECRET_KEY_PREFIX = 'bureau-hook-secret:v1:';

/** A stored record with the exact text it was read as, which a compare-and-swap write compares. */
export interface Stored<Record> {
  /** The decoded record. */
  readonly record: Record;
  /** The stored text. */
  readonly raw: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The action a stored record names, or `undefined` when it names none this version knows. */
function parseAction(value: Record<string, unknown>): HookAction | undefined {
  const action = value['action'];
  // A record written before actions existed: its top-level `url` is the webhook's.
  if (action === undefined) {
    return typeof value['url'] === 'string' ? { type: 'webhook', url: value['url'] } : undefined;
  }
  if (!isRecord(action)) return undefined;
  if (action['type'] === 'webhook' && typeof action['url'] === 'string') {
    // The top-level `url` is the one a release that predates actions writes, so when the two
    // differ (a rollback, an update, a roll forward) it is the later of the two.
    return {
      type: 'webhook',
      url: typeof value['url'] === 'string' ? value['url'] : action['url'],
    };
  }
  if (
    action['type'] === 'start-workflow' &&
    typeof action['workflowId'] === 'string' &&
    (action['input'] === 'payload' || action['input'] === 'event')
  ) {
    return { type: 'start-workflow', workflowId: action['workflowId'], input: action['input'] };
  }
  if (
    action['type'] === 'notify' &&
    (action['title'] === undefined || typeof action['title'] === 'string')
  ) {
    return action['title'] === undefined
      ? { type: 'notify' }
      : { type: 'notify', title: action['title'] };
  }
  if (
    action['type'] === 'plugin' &&
    typeof action['plugin'] === 'string' &&
    typeof action['kind'] === 'string'
  ) {
    return action['configuration'] === undefined
      ? { type: 'plugin', plugin: action['plugin'], kind: action['kind'] }
      : {
          type: 'plugin',
          plugin: action['plugin'],
          kind: action['kind'],
          configuration: action['configuration'],
        };
  }
  return undefined;
}

/**
 * The scope a stored record names, or `undefined` when it names none. A scope this release does not
 * know stays on the record as it was written, fields it does not read included, so that a rename does
 * not lose it. A value it cannot read at all becomes a scope that matches nothing (`kind: ''`). It
 * never reads as no scope, which would fire the hook across the whole Bureau, and never makes the
 * record unreadable, which would delete its pending deliveries.
 */
function parseScope(value: unknown): HookScope | undefined {
  if (value === undefined) return undefined;
  if (isRecord(value) && typeof value['kind'] === 'string' && typeof value['id'] === 'string') {
    return value as unknown as HookScope;
  }
  return { kind: '', id: '' };
}

/**
 * The text a hook is stored as. A webhook hook also keeps its `url` at the top level, where a
 * release that predates actions reads it: without it that release could not parse the record, and
 * would delete the hook's pending deliveries as it does for any hook it cannot read. A hook of
 * another action has no `url`, so it is not readable there (see `documentation/hooks.md`).
 */
function serializedHook(record: HookRecord): string {
  // A default hook (COR-2179) is written as version 3, whatever its scope, so a release that
  // predates them refuses it instead of firing a hook its owner turned off. A scoped record is
  // written as version 2, so a release that predates scopes refuses to read it (it reads only
  // version 1) instead of firing it for the whole Bureau. Clearing the scope writes version 1 again.
  const version = record.declaredBy !== undefined ? 3 : record.scope === undefined ? 1 : 2;
  const versioned = { ...record, version };
  return JSON.stringify(
    record.action.type === 'webhook' ? { ...versioned, url: record.action.url } : versioned,
  );
}

/**
 * The origin a stored `declaredBy` names, or `undefined` when it is not one: a plugin name, and the
 * two marks present only as `true`.
 */
function parseDeclaredBy(value: unknown): HookDeclaredBy | undefined {
  if (!isRecord(value)) return undefined;
  const { plugin, ownerDisabled, withdrawn } = value;
  if (typeof plugin !== 'string' || plugin === '') return undefined;
  if (ownerDisabled !== undefined && ownerDisabled !== true) return undefined;
  if (withdrawn !== undefined && withdrawn !== true) return undefined;
  return {
    plugin,
    ...(ownerDisabled === true ? { ownerDisabled: true as const } : {}),
    ...(withdrawn === true ? { withdrawn: true as const } : {}),
  };
}

function parseHook(raw: string): HookRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  // `declaredBy` belongs to version 3 and to no other: a version 3 record without a valid one, and
  // a version 1 or 2 record that carries one, are refused rather than read as an owner's hook.
  const version = value['version'];
  const storedDeclaredBy = value['declaredBy'];
  const declaredBy = version === 3 ? parseDeclaredBy(storedDeclaredBy) : undefined;
  if (version === 3 ? declaredBy === undefined : storedDeclaredBy !== undefined) return undefined;
  if (
    (version !== 1 && version !== 2 && version !== 3) ||
    typeof value['id'] !== 'string' ||
    typeof value['owner'] !== 'string' ||
    (value['workspaceAuthority'] !== undefined &&
      readRunWorkspaceAuthority(value['workspaceAuthority']) === undefined) ||
    !Array.isArray(value['events']) ||
    typeof value['enabled'] !== 'boolean' ||
    typeof value['revision'] !== 'number'
  ) {
    return undefined;
  }
  const action = parseAction(value);
  if (action === undefined) return undefined;
  const { url: _legacyUrl, scope: storedScope, declaredBy: _stored, ...rest } = value;
  const scope = parseScope(storedScope);
  return {
    ...rest,
    ...(scope === undefined ? {} : { scope }),
    ...(declaredBy === undefined ? {} : { declaredBy }),
    action,
  } as unknown as HookRecord;
}

/** Whether a stored value is a delivery's `eventStarter`. */
function isEventStarter(value: unknown): boolean {
  return isRecord(value) && (value['startedBy'] === undefined || isRunStarter(value['startedBy']));
}

function parseDelivery(raw: string): HookDeliveryRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !isRecord(value) ||
    value['version'] !== 1 ||
    typeof value['id'] !== 'string' ||
    typeof value['hookId'] !== 'string' ||
    typeof value['owner'] !== 'string' ||
    (value['workspaceAuthority'] !== undefined &&
      readRunWorkspaceAuthority(value['workspaceAuthority']) === undefined) ||
    (value['startedBy'] !== undefined && !isRunStarter(value['startedBy'])) ||
    (value['eventStarter'] !== undefined && !isEventStarter(value['eventStarter'])) ||
    (value['sentAgain'] !== undefined && value['sentAgain'] !== true) ||
    typeof value['status'] !== 'string' ||
    !Array.isArray(value['attempts']) ||
    typeof value['revision'] !== 'number' ||
    typeof value['leaseUntil'] !== 'number'
  ) {
    return undefined;
  }
  // A record written before actions existed has no `actionType`, and is a webhook delivery.
  const actionType = value['actionType'] ?? 'webhook';
  if (actionType === 'webhook') {
    if (!isRecord(value['request'])) return undefined;
    return { ...value, actionType } as unknown as HookDeliveryRecord;
  }
  if (
    (actionType !== 'start-workflow' && actionType !== 'notify' && actionType !== 'plugin') ||
    !isRecord(value['work'])
  ) {
    return undefined;
  }
  return value as unknown as HookDeliveryRecord;
}

/** The hook and delivery records of one Bureau. */
export interface HookStore {
  /** The hook, or `undefined` when there is none or its record cannot be read. */
  getHook(id: string): Promise<Stored<HookRecord> | undefined>;
  /** Every readable hook. */
  listHooks(): Promise<readonly HookRecord[]>;
  /** Writes a new hook; `false` when the id is taken. */
  createHook(record: HookRecord): Promise<boolean>;
  /** Replaces `before` with `after`; `false` when the hook is no longer `before`. */
  replaceHook(before: Stored<HookRecord>, after: HookRecord): Promise<boolean>;
  /** Removes `before`; `false` when the hook is no longer `before`. */
  deleteHook(before: Stored<HookRecord>): Promise<boolean>;
  /** The delivery, or `undefined` when there is none or its record cannot be read. */
  getDelivery(id: string): Promise<Stored<HookDeliveryRecord> | undefined>;
  /** Every readable delivery. Reads every record; resume uses {@link HookStore.listPendingDeliveryIds}. */
  listDeliveries(): Promise<readonly HookDeliveryRecord[]>;
  /** Every readable delivery with the text it was read as, for a conditional removal. */
  listStoredDeliveries(): Promise<readonly Stored<HookDeliveryRecord>[]>;
  /** The ids of the pending deliveries, from the pending index: no record is read. */
  listPendingDeliveryIds(): Promise<readonly string[]>;
  /**
   * Indexes the pending deliveries written before the index existed, once per store. Each index key
   * is written only while its record is still what was read, so a delivery that settled meanwhile
   * is not indexed.
   */
  indexPendingDeliveries(): Promise<void>;
  /** Writes a new delivery, and its pending index key when it is pending; `false` when the id is taken. */
  createDelivery(record: HookDeliveryRecord): Promise<boolean>;
  /**
   * Replaces `before` with `after` and sets or removes the pending index key to match `after`'s
   * status, in one batch; `false` when the delivery is no longer `before`.
   */
  replaceDelivery(before: Stored<HookDeliveryRecord>, after: HookDeliveryRecord): Promise<boolean>;
  /** Removes `before` and its pending index key; `false` when the delivery is no longer `before`. */
  deleteDelivery(before: Stored<HookDeliveryRecord>): Promise<boolean>;
  /** Removes every delivery of a hook, with their pending index keys. */
  deleteDeliveriesOf(hookId: string): Promise<void>;
}

/** Builds the {@link HookStore} over `kv`. */
export function createHookStore(kv: ConditionalTextValueStore): HookStore {
  async function readAll<Record>(
    prefix: string,
    parse: (raw: string) => Record | undefined,
  ): Promise<Record[]> {
    const records: Record[] = [];
    for (const key of await kv.list(prefix)) {
      const raw = await kv.get(key);
      const record = raw === null ? undefined : parse(raw);
      if (record !== undefined) records.push(record);
    }
    return records;
  }

  async function readOne<Record>(
    key: string,
    parse: (raw: string) => Record | undefined,
  ): Promise<Stored<Record> | undefined> {
    const raw = await kv.get(key);
    if (raw === null) return undefined;
    const record = parse(raw);
    return record === undefined ? undefined : { record, raw };
  }

  const deliveryKey = (id: string): string => `${HOOK_DELIVERY_KEY_PREFIX}${id}`;
  const pendingKey = (id: string): string => `${HOOK_DELIVERY_PENDING_KEY_PREFIX}${id}`;

  /** The operation that leaves the pending index key of `record` as its status says. */
  function indexOperation(record: HookDeliveryRecord): TextValueStoreBatchOperation {
    return record.status === 'pending'
      ? { type: 'set', key: pendingKey(record.id), value: '' }
      : { type: 'delete', key: pendingKey(record.id) };
  }

  return {
    getHook: (id) => readOne(`${HOOK_KEY_PREFIX}${id}`, parseHook),
    listHooks: () => readAll(HOOK_KEY_PREFIX, parseHook),
    createHook: (record) =>
      kv.conditionalBatch(
        [{ key: `${HOOK_KEY_PREFIX}${record.id}`, expectedValue: null }],
        [{ type: 'set', key: `${HOOK_KEY_PREFIX}${record.id}`, value: serializedHook(record) }],
      ),
    replaceHook: (before, after) =>
      kv.conditionalBatch(
        [{ key: `${HOOK_KEY_PREFIX}${before.record.id}`, expectedValue: before.raw }],
        [
          {
            type: 'set',
            key: `${HOOK_KEY_PREFIX}${before.record.id}`,
            value: serializedHook(after),
          },
        ],
      ),
    deleteHook: (before) =>
      kv.conditionalBatch(
        [{ key: `${HOOK_KEY_PREFIX}${before.record.id}`, expectedValue: before.raw }],
        [{ type: 'delete', key: `${HOOK_KEY_PREFIX}${before.record.id}` }],
      ),
    getDelivery: (id) => readOne(deliveryKey(id), parseDelivery),
    listDeliveries: () => readAll(HOOK_DELIVERY_KEY_PREFIX, parseDelivery),
    async listStoredDeliveries() {
      const stored: Stored<HookDeliveryRecord>[] = [];
      for (const key of await kv.list(HOOK_DELIVERY_KEY_PREFIX)) {
        const raw = await kv.get(key);
        const record = raw === null ? undefined : parseDelivery(raw);
        if (raw !== null && record !== undefined) stored.push({ record, raw });
      }
      return stored;
    },
    async listPendingDeliveryIds() {
      const keys = await kv.list(HOOK_DELIVERY_PENDING_KEY_PREFIX);
      return keys.map((key) => key.slice(HOOK_DELIVERY_PENDING_KEY_PREFIX.length));
    },
    async indexPendingDeliveries() {
      if (await kv.has(HOOK_DELIVERY_INDEX_BUILT_KEY)) return;
      for (const key of await kv.list(HOOK_DELIVERY_KEY_PREFIX)) {
        const raw = await kv.get(key);
        const record = raw === null ? undefined : parseDelivery(raw);
        if (raw === null || record === undefined || record.status !== 'pending') continue;
        await kv.conditionalBatch(
          [{ key, expectedValue: raw }],
          [{ type: 'set', key: pendingKey(record.id), value: '' }],
        );
      }
      await kv.set(HOOK_DELIVERY_INDEX_BUILT_KEY, '1');
    },
    createDelivery: (record) =>
      kv.conditionalBatch(
        [{ key: deliveryKey(record.id), expectedValue: null }],
        [
          { type: 'set', key: deliveryKey(record.id), value: JSON.stringify(record) },
          indexOperation(record),
        ],
      ),
    replaceDelivery: (before, after) =>
      kv.conditionalBatch(
        [{ key: deliveryKey(before.record.id), expectedValue: before.raw }],
        [
          { type: 'set', key: deliveryKey(before.record.id), value: JSON.stringify(after) },
          indexOperation(after),
        ],
      ),
    deleteDelivery: (before) =>
      kv.conditionalBatch(
        [{ key: deliveryKey(before.record.id), expectedValue: before.raw }],
        [
          { type: 'delete', key: deliveryKey(before.record.id) },
          { type: 'delete', key: pendingKey(before.record.id) },
        ],
      ),
    async deleteDeliveriesOf(hookId) {
      for (const record of await readAll(HOOK_DELIVERY_KEY_PREFIX, parseDelivery)) {
        if (record.hookId !== hookId) continue;
        // Unconditional, as before: the hook is gone, and so is whatever was driving this delivery.
        await kv.conditionalBatch(
          [],
          [
            { type: 'delete', key: deliveryKey(record.id) },
            { type: 'delete', key: pendingKey(record.id) },
          ],
        );
      }
    },
  };
}

/** A {@link HookSecretStore} that keeps the sealed secrets in `kv`: the default when a host injects none. */
export function createKvHookSecretStore(kv: ConditionalTextValueStore): HookSecretStore {
  return {
    async get(hookId) {
      const raw = await kv.get(`${HOOK_SECRET_KEY_PREFIX}${hookId}`);
      if (raw === null) return undefined;
      try {
        return JSON.parse(raw) as EncryptedValue;
      } catch {
        return undefined;
      }
    },
    async set(hookId, encrypted) {
      await kv.set(`${HOOK_SECRET_KEY_PREFIX}${hookId}`, JSON.stringify(encrypted));
    },
    async delete(hookId) {
      await kv.delete(`${HOOK_SECRET_KEY_PREFIX}${hookId}`);
    },
  };
}

/** The reference a hook's secret is sealed under, so a ciphertext copied to another hook does not open. */
function secretReferenceOf(hookId: string): string {
  return `hook-secret:${hookId}`;
}

/** Seals a hook's signing secret under the current answer key. */
export async function sealHookSecret(
  hookId: string,
  secret: string,
  keys: AnswerEncryptionKeys,
): Promise<EncryptedValue> {
  const sealed = await sealValue(secretReferenceOf(hookId), secret, keys);
  return sealed.encrypted;
}

/**
 * A hook's signing secret in plaintext, for the instant a delivery is signed. Throws `HookError`
 * `secret-unavailable` when there is none, or it does not open (a retired key that is no longer held).
 */
export async function openHookSecret(
  hookId: string,
  secrets: HookSecretStore,
  keys: AnswerEncryptionKeys,
): Promise<string> {
  const encrypted = await secrets.get(hookId);
  if (encrypted === undefined) {
    throw new HookError('secret-unavailable', 'The hook has no signing secret');
  }
  try {
    return await openSealedAnswer(secretReferenceOf(hookId), encrypted, keys);
  } catch {
    throw new HookError('secret-unavailable', 'The hook’s signing secret cannot be opened');
  }
}
