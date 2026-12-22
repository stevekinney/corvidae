/**
 * Where an installation keeps its model connections: a Bungalow home at `<home>/model-connections`,
 * whose records are sealed and bound to this installation. A writer holds that home's lock, under
 * the instance guard its command already holds.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

import { openLocalBungalow, type Bungalow } from '@lostgradient/bungalow';
import {
  exportEncryptionKey,
  generateEncryptionKey,
  importEncryptionKey,
  type EncryptionKey,
} from '@lostgradient/cryptography';
import {
  createBungalowRecordStore,
  createSealedCredentialStore,
  createWriteSerializer,
  credentialKeyOf,
  type SealedCredentialStore,
  type SealedRecordStore,
} from '@lostgradient/model-connections/credential-store';
import {
  createConnectionRegistry,
  createSignInCredentialStore,
  type ConnectionRegistry,
  type ConnectionSource,
} from '@lostgradient/model-connections/sign-in-store';

import {
  emptyConnectionsState,
  parseApiKeyRecord,
  parseConnectionsState,
  parseSealingKeyRecord,
  type ConnectionsState,
  type ProviderName,
} from './connection-records.ts';
import { CommandFailure, errorCode } from './failure.ts';
import type { Installation } from './installation.ts';

const directoryName = 'model-connections';
const sealingKeyName = 'worker-connection-key';

/** What each provider's connection is made from, for the registry's stable identifier. */
export const connectionSources: Readonly<Record<ProviderName, ConnectionSource>> = {
  chatgpt: { provider: 'chatgpt', kind: 'plan', reference: 'chatgpt-account' },
  openai: { provider: 'openai', kind: 'api-key', reference: 'openai-api-key' },
};

export type ConnectionHome = {
  readonly bungalow: Bungalow;
  /** The installation, which owns every record. */
  readonly owner: string;
  /** The store of the ChatGPT account and of the eligibility record. */
  readonly signInStore: SealedCredentialStore;
  readonly registry: ConnectionRegistry;
  /** The stored API key, or `null` when there is none. */
  readApiKey(): Promise<string | null>;
  /** Replaces the stored API key; `null` removes it. `confirm` runs just before the write. */
  writeApiKey(apiKey: string | null, confirm?: () => void): Promise<void>;
  /** The revisions of the sealed records that hold the credential: they change with every renewal. */
  credentialRevision(provider: ProviderName): Promise<string>;
  /** The state as last read or written here. The instance guard keeps every other writer out. */
  state(): ConnectionsState;
  save(next: ConnectionsState): Promise<void>;
  close(): void;
};

export type ConnectionHomeOptions = {
  readonly installation: Installation;
  readonly access: 'read' | 'write';
  /** Runs after each durable write. For tests, which end the process there. */
  readonly afterWrite?: (() => void) | undefined;
};

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** The sealing key, made and stored by the first writer. A reader of a home without one has none. */
async function sealingKey(
  bungalow: Bungalow,
  options: ConnectionHomeOptions,
): Promise<EncryptionKey | undefined> {
  const stored = await bungalow.deploymentSecrets.read(sealingKeyName);
  if (stored !== undefined && stored !== '')
    return importEncryptionKey(parseSealingKeyRecord(stored).key);
  if (options.access === 'read') return undefined;
  // Exported only here, to be kept: what is used afterwards cannot be exported.
  const key = await exportEncryptionKey(await generateEncryptionKey());
  await bungalow.deploymentSecrets.write(sealingKeyName, JSON.stringify({ version: 1, key }));
  options.afterWrite?.();
  return importEncryptionKey(key);
}

/** `undefined` when a reader finds no connection home at all. */
export async function openConnectionHome(
  options: ConnectionHomeOptions,
): Promise<ConnectionHome | undefined> {
  const { installation, access } = options;
  const root = join(installation.home, directoryName);
  if (access === 'read' && !exists(join(root, 'deployment-id'))) return undefined;
  const bungalow = await openLocalBungalow({ name: 'corvidae-worker', root, access });
  try {
    const key = await sealingKey(bungalow, options);
    if (key === undefined) {
      bungalow.close();
      return undefined;
    }
    return await composeHome(bungalow, key, options);
  } catch (error) {
    bungalow.close();
    throw error;
  }
}

async function composeHome(
  bungalow: Bungalow,
  key: EncryptionKey,
  options: ConnectionHomeOptions,
): Promise<ConnectionHome> {
  const owner = options.installation.installationId;
  const workspaceId = bungalow.workspaceId;
  const inner = createBungalowRecordStore(bungalow, {
    serializer: createWriteSerializer(),
    exclusiveHomeLock: options.access === 'write',
  });
  const records: SealedRecordStore = {
    writable: inner.writable,
    versioned: inner.versioned,
    read: (name) => inner.read(name),
    async write(name, text, expectedRevision) {
      const written = await inner.write(name, text, expectedRevision);
      if (written.outcome === 'committed') options.afterWrite?.();
      return written;
    },
  };
  const keys = { current: key };
  const sealed = createSealedCredentialStore({ records, keys, workspaceId });
  const signInStore = createSignInCredentialStore({ records, keys, workspaceId, ownerId: owner });
  const registry = createConnectionRegistry({
    store: sealed,
    workspaceId,
    ownerId: owner,
    audience: owner,
  });
  const keyOf = (provider: string, connectionId: string) =>
    credentialKeyOf({ ownerId: owner, workspaceId, provider, connectionId });
  const stateKey = keyOf('personal-worker', 'state');
  const apiKeyKey = keyOf('openai', 'api-key');

  const stored = await sealed.read(stateKey);
  let state = stored === undefined ? emptyConnectionsState : parseConnectionsState(stored.value);
  let revision = stored?.revision;

  async function replace(recordKey: string, value: unknown, expected: string | undefined) {
    const written = await sealed.write(recordKey, value, expected);
    if (!written.ok) throw new CommandFailure('A connection record changed while it was written.');
    return written.revision;
  }

  return {
    bungalow,
    owner,
    signInStore,
    registry,
    async readApiKey() {
      const record = await sealed.read(apiKeyKey);
      return record === undefined ? null : parseApiKeyRecord(record.value).apiKey;
    },
    async writeApiKey(apiKey, confirm) {
      const current = await sealed.read(apiKeyKey);
      // A newer version's record is refused here, before it could be replaced.
      if (current !== undefined) parseApiKeyRecord(current.value);
      confirm?.();
      await replace(apiKeyKey, { version: 1, apiKey }, current?.revision);
    },
    async credentialRevision(provider) {
      const reads =
        provider === 'openai'
          ? [sealed.read(apiKeyKey)]
          : state.clients.map((client) => signInStore.read(client));
      const held = await Promise.all(reads);
      return JSON.stringify(held.map((record) => record?.revision ?? ''));
    },
    state: () => state,
    async save(next) {
      revision = await replace(stateKey, next, revision);
      state = next;
    },
    close: () => bungalow.close(),
  };
}
