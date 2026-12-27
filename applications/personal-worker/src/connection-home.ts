/**
 * Where an installation keeps its model connections: a Bungalow home at `<home>/model-connections`,
 * whose records are sealed and bound to this installation. A writer holds that home's lock, under
 * the instance guard its command already holds.
 */
import { lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { openLocalBungalow, type Bungalow } from '@lostgradient/bungalow';
import {
  exportEncryptionKey,
  generateEncryptionKey,
  importEncryptionKey,
  type EncryptionKey,
} from '@lostgradient/cryptography';
import {
  createCredentialEligibilityStore,
  NewerEligibilityRecordError,
} from '@lostgradient/host-eligibility';
import {
  createBungalowRecordStore,
  createSealedCredentialStore,
  createWriteSerializer,
  credentialKeyOf,
  credentialSecretName,
  SEALED_CREDENTIAL_FORMAT,
  SEALED_CREDENTIAL_VERSION,
  type CredentialBinding,
  type SealedCredentialStore,
  type SealedRecordStore,
} from '@lostgradient/model-connections/credential-store';
import {
  CONNECTION_REGISTRY_PROVIDER,
  createConnectionRegistry,
  createSignInCredentialStore,
  signInBindingOf,
  withoutRenewalClaims,
  type ConnectionRegistry,
  type ConnectionSource,
  type SIGN_IN_FIXED_SLOTS,
} from '@lostgradient/model-connections/sign-in-store';

import {
  emptyConnectionsState,
  isNewerVersion,
  NewerRecord,
  parseApiKeyRecord,
  parseConnectionsState,
  parseSealingKeyRecord,
  providerNames,
  type ConnectionsState,
  type ProviderName,
} from './connection-records.ts';
import { CommandFailure, errorCode } from './failure.ts';
import type { Installation } from './installation.ts';

const directoryName = 'model-connections';
const sealingKeyName = 'worker-connection-key';
/** The store key `@lostgradient/host-eligibility` keeps its record under. */
const eligibilityKey = 'eligibility-state' satisfies keyof typeof SIGN_IN_FIXED_SLOTS;

/** What each provider's connection is made from, for the registry's stable identifier. */
export const connectionSources: Readonly<Record<ProviderName, ConnectionSource>> = {
  chatgpt: { provider: 'chatgpt', kind: 'plan', reference: 'chatgpt-account' },
  openai: { provider: 'openai', kind: 'api-key', reference: 'openai-api-key' },
};

/**
 * The sealing key or the connection state cannot be read, so nothing stored under them can be.
 * `disconnect` is the way out.
 */
export class UnreadableConnections extends CommandFailure {
  constructor() {
    super(
      'The stored connections cannot be read: the sealing key or the connection state is damaged. Run disconnect to remove them, then connect again.',
    );
    this.name = 'UnreadableConnections';
  }
}

/**
 * The eligibility record or the connection list belongs to a newer version. Both providers use
 * both, so neither provider can be used.
 */
export class NewerSharedRecord extends NewerRecord {
  constructor(what: 'eligibility record' | 'connection list') {
    super(what);
    this.name = 'NewerSharedRecord';
  }
}

/** Whether a sealed file's text says it is a newer version than this one writes. It needs no key. */
function isNewerEnvelope(text: string): boolean {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    return false;
  }
  const { format, version } = (envelope ?? {}) as { format?: unknown; version?: unknown };
  return (
    format === SEALED_CREDENTIAL_FORMAT &&
    typeof version === 'number' &&
    version > SEALED_CREDENTIAL_VERSION
  );
}

/**
 * Whether any sealed file in the home says it is a newer version than this one writes. Read from the
 * files themselves, so it needs no key and no name for a record.
 */
export function holdsNewerEnvelope(installation: Installation): boolean {
  const secrets = join(installation.home, directoryName, 'secrets');
  if (!exists(secrets)) return false;
  return readdirSync(secrets).some((name) => {
    try {
      return isNewerEnvelope(readFileSync(join(secrets, name), 'utf8'));
    } catch {
      return false;
    }
  });
}

/** Called around each filesystem change of a removal, as around each record write. */
export type RemovalSteps = {
  readonly beforeWrite?: (() => void) | undefined;
  readonly afterWrite?: (() => void) | undefined;
};

/** Where a removal that was started stands until its report has been delivered. */
export function removalDirectory(installation: Installation): string {
  return join(installation.home, `${directoryName}.removing`);
}

/**
 * Whether a removal was started and its report may not have been seen. The directory stands for a
 * token that may still be live, which the records that went with it can no longer say.
 */
export function holdsUnfinishedRemoval(installation: Installation): boolean {
  return exists(removalDirectory(installation));
}

function step(steps: RemovalSteps, change: () => void): void {
  steps.beforeWrite?.();
  change();
  steps.afterWrite?.();
}

/** One filesystem call at a time, and never through a link. */
function empty(directory: string, steps: RemovalSteps): void {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (lstatSync(path).isDirectory()) {
      empty(path, steps);
      step(steps, () => rmdirSync(path));
    } else step(steps, () => unlinkSync(path));
  }
}

/** Deletes what a started removal still holds, and keeps the directory that says it was started. */
export function finishRemoval(installation: Installation, steps: RemovalSteps = {}): void {
  if (holdsUnfinishedRemoval(installation)) empty(removalDirectory(installation), steps);
}

/** Once the report of a removal has been delivered. */
export function forgetRemoval(installation: Installation, steps: RemovalSteps = {}): void {
  step(steps, () => rmdirSync(removalDirectory(installation)));
}

/**
 * Removes the whole connection home, for one that can no longer be read. It leaves it under another
 * name in one step, so no command ever finds it half there, and is then deleted.
 */
export function removeConnectionHome(installation: Installation, steps: RemovalSteps = {}): void {
  step(steps, () =>
    renameSync(join(installation.home, directoryName), removalDirectory(installation)),
  );
  finishRemoval(installation, steps);
}

/** What replaces a record that had to be removed unread: the package reads it as no account. */
export const removedRecord = { version: 1, removed: true } as const;

/** Whether a stored record can be read, was removed, is damaged or belongs to a newer version. */
export type RecordCondition = 'absent' | 'readable' | 'damaged' | 'newer';

/** Judges a version 1 value that opened. */
type Validity = (value: unknown) => boolean | Promise<boolean>;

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
  /** Whether the API key record can be read. */
  apiKeyCondition(): Promise<RecordCondition>;
  /** Whether the sign-in record under `key` can be read. */
  signInCondition(key: string, isValid?: Validity): Promise<RecordCondition>;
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
  /** Runs before each record write. For tests, which make one fail there. */
  readonly beforeWrite?: (() => void) | undefined;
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

type SealingKey = {
  readonly key: EncryptionKey;
  /** Stores a key just made, once nothing sealed under an earlier one turns out to be there. */
  readonly keep: (() => Promise<void>) | undefined;
};

/** The stored sealing key, or a new one that is not stored yet. */
async function sealingKey(bungalow: Bungalow): Promise<SealingKey> {
  const stored = await bungalow.deploymentSecrets.read(sealingKeyName);
  if (stored !== undefined && stored !== '') {
    try {
      return {
        key: await importEncryptionKey(parseSealingKeyRecord(stored).key),
        keep: undefined,
      };
    } catch (error) {
      if (error instanceof NewerRecord) throw error;
      throw new UnreadableConnections();
    }
  }
  // Exported only here, to be kept: what is used afterwards cannot be exported.
  const exported = await exportEncryptionKey(await generateEncryptionKey());
  return {
    key: await importEncryptionKey(exported),
    keep: () =>
      bungalow.deploymentSecrets.write(
        sealingKeyName,
        JSON.stringify({ version: 1, key: exported }),
      ),
  };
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
    const home = await composeHome(bungalow, await sealingKey(bungalow), options);
    if (home === undefined) bungalow.close();
    return home;
  } catch (error) {
    bungalow.close();
    throw error;
  }
}

/** What the saved connections are, and whether each one's sealed record exists. */
export type SavedConnections =
  | { readonly state: 'none' | 'unreadable' | 'newer' | 'removal_unfinished' }
  | {
      readonly state: 'read';
      readonly entries: readonly {
        readonly provider: ProviderName;
        readonly record: 'present' | 'absent';
      }[];
    };

/**
 * Lists the saved connections without writing and without decrypting a credential: only the
 * connection state, the connection list and the eligibility record are unsealed, which hold no key
 * and no token, and a provider's records are looked up by name.
 */
export async function readSavedConnections(installation: Installation): Promise<SavedConnections> {
  let home: ConnectionHome | undefined;
  try {
    if (holdsUnfinishedRemoval(installation)) return { state: 'removal_unfinished' };
    if (holdsNewerEnvelope(installation)) return { state: 'newer' };
    home = await openConnectionHome({ installation, access: 'read' });
    if (home === undefined) return { state: isUnidentified(installation) ? 'unreadable' : 'none' };
    const { bungalow, owner } = home;
    const isSealed = async (binding: Parameters<typeof credentialSecretName>[0]) =>
      Boolean(await bungalow.deploymentSecrets.read(credentialSecretName(binding)));
    const { connections, clients } = home.state();
    const entries = [];
    for (const provider of providerNames) {
      if (!connections.some((entry) => entry.provider === provider)) continue;
      const bindings =
        provider === 'openai'
          ? [
              {
                ownerId: owner,
                workspaceId: bungalow.workspaceId,
                provider,
                connectionId: 'api-key',
              },
            ]
          : clients.map((client) => signInBindingOf(owner, bungalow.workspaceId, client));
      const found = await Promise.all(bindings.map(isSealed));
      entries.push({ provider, record: found.includes(true) ? 'present' : 'absent' } as const);
    }
    return { state: 'read', entries };
  } catch (error) {
    // Only the kind of failure is kept: a message can name a path.
    return { state: error instanceof NewerRecord ? 'newer' : 'unreadable' };
  } finally {
    home?.close();
  }
}

/** A connection home that holds files and no identity, which a writer refuses to open. */
function isUnidentified(installation: Installation): boolean {
  const root = join(installation.home, directoryName);
  if (!exists(root)) return false;
  if (exists(join(root, 'deployment-id'))) return false;
  return readdirSync(root).some((name) => name !== 'lock' && !name.endsWith('.tmp'));
}

async function composeHome(
  bungalow: Bungalow,
  { key, keep }: SealingKey,
  options: ConnectionHomeOptions,
): Promise<ConnectionHome | undefined> {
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
      options.beforeWrite?.();
      const written = await inner.write(name, text, expectedRevision);
      if (written.outcome === 'committed') options.afterWrite?.();
      return written;
    },
  };
  const keys = { current: key };
  const sealed = createSealedCredentialStore({ records, keys, workspaceId });
  // A writer holds this home's lock across every write and token request, so no claim is kept.
  const signInStore = withoutRenewalClaims(
    createSignInCredentialStore({ records, keys, workspaceId, ownerId: owner }),
  );
  const registry = createConnectionRegistry({
    store: sealed,
    workspaceId,
    ownerId: owner,
    audience: owner,
  });
  const bindingOf = (provider: string, connectionId: string): CredentialBinding => ({
    ownerId: owner,
    workspaceId,
    provider,
    connectionId,
  });
  const stateBinding = bindingOf('personal-worker', 'state');
  const stateKey = credentialKeyOf(stateBinding);
  const apiKeyBinding = bindingOf('openai', 'api-key');
  const apiKeyKey = credentialKeyOf(apiKeyBinding);

  /** Read outside the seal, so a command that only reads sees it as one that writes does. */
  async function hasNewerEnvelope(binding: CredentialBinding): Promise<boolean> {
    const record = await records.read(credentialSecretName(binding));
    return record !== undefined && isNewerEnvelope(record.text);
  }

  async function conditionOf(
    binding: CredentialBinding,
    isValid: Validity = () => true,
  ): Promise<RecordCondition> {
    if (await hasNewerEnvelope(binding)) return 'newer';
    const stored = await sealed.read(credentialKeyOf(binding));
    if (stored === undefined) return 'absent';
    const { value } = stored;
    if (typeof value !== 'object' || value === null) return 'damaged';
    if (isNewerVersion(value)) return 'newer';
    if ((value as { removed?: unknown }).removed === true) return 'absent';
    return (await isValid(value)) ? 'readable' : 'damaged';
  }

  /** Refuses a newer record that both providers use, before anything here is written. */
  async function requireSharedRecords(): Promise<void> {
    if ((await conditionOf(bindingOf(CONNECTION_REGISTRY_PROVIDER, 'registry'))) === 'newer')
      throw new NewerSharedRecord('connection list');
    if (await hasNewerEnvelope(signInBindingOf(owner, workspaceId, eligibilityKey)))
      throw new NewerSharedRecord('eligibility record');
    try {
      await createCredentialEligibilityStore(signInStore).read();
    } catch (error) {
      if (error instanceof NewerEligibilityRecordError)
        throw new NewerSharedRecord('eligibility record');
      // Any other failure is said where the record is used.
    }
  }

  const condition = await conditionOf(stateBinding);
  if (condition === 'newer') throw new NewerRecord('connection state');
  if (condition === 'damaged') throw new UnreadableConnections();
  await requireSharedRecords();
  const stored = await sealed.read(stateKey);
  let state: ConnectionsState = emptyConnectionsState;
  if (stored !== undefined) {
    try {
      state = parseConnectionsState(stored.value);
    } catch (error) {
      if (error instanceof NewerRecord) throw error;
      throw new UnreadableConnections();
    }
  }
  let revision = stored?.revision;
  if (keep !== undefined) {
    if (options.access === 'read') {
      if (stored === undefined) return undefined;
    } else {
      await keep();
      options.afterWrite?.();
    }
  }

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
      // A newer version's record is refused here, before it could be replaced. A damaged one is not.
      if ((await conditionOf(apiKeyBinding)) === 'newer') throw new NewerRecord('API key record');
      const current = await sealed.read(apiKeyKey);
      confirm?.();
      await replace(apiKeyKey, { version: 1, apiKey }, current?.revision);
    },
    apiKeyCondition: () =>
      conditionOf(apiKeyBinding, (value) => {
        try {
          parseApiKeyRecord(value);
          return true;
        } catch {
          return false;
        }
      }),
    signInCondition: (recordKey, isValid) =>
      conditionOf(signInBindingOf(owner, workspaceId, recordKey), isValid),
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
