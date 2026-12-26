/**
 * One authorized connection revision, bound to one user's GitHub token. The descriptor and the
 * claim are copied once; every check admits that same claim again, so a replaced connection is
 * refused and never followed to its replacement.
 *
 * @module copilot-connection-binding
 */

import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import {
  parseDiscoveryResponse,
  parseModelConnection,
  ProviderFailure,
  type AdmissionReason,
  type AdmissionRequest,
  type DiscoveryResponse,
  type ModelConnection,
  type ProviderAdmission,
  type ProviderFailureCode,
} from '@lostgradient/model-connections';

import {
  clientOptions,
  createDirectoriesFor,
  directoriesOf,
  type CopilotClientPort,
  type CopilotDirectories,
} from './copilot-client';
import { identityOf, modelsOf } from './copilot-messages';
import { CopilotConnectionRefusedError, type CopilotRefusalReason } from './errors';

export interface CopilotConnectionBindingOptions {
  /** The host's admission, which judges the connection before every turn and records failures. */
  readonly admission: ProviderAdmission;
  /** The descriptor the turn was authorized under, with its revision. Copied at once. */
  readonly connection: ModelConnection;
  /** The admission claim, including the selection the person made. Copied at once. */
  readonly request: AdmissionRequest;
  /** The GitHub login the runtime must report. */
  readonly account: string;
  /**
   * The host's authorization epoch: it advances on every sign-out, revoke, replace and disconnect.
   * It is read once when the binding is created, and every later check is refused once the host
   * reports another. An epoch that cannot be read at creation refuses every check.
   */
  readonly readEpoch: () => Promise<string | number>;
  /** Builds a Copilot SDK client: `(options) => new CopilotClient(options)`. */
  readonly createClient: (options: Record<string, unknown>) => CopilotClientPort;
  /** Where the runtimes keep their state. Absolute, and it must exist. */
  readonly stateDirectory: string;
}

/** One connection revision. Every method asks the host again. */
export interface CopilotConnectionBinding {
  /** The connection this binding was authorized for. */
  readonly connectionId: string;
  /** The revision it was authorized at. */
  readonly revision: number;
  /** The GitHub login it is for, in lower case. */
  readonly account: string;
  /** Reads the host's authorization now, against the epoch the binding was created under. */
  check(): Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: CopilotRefusalReason }
  >;
  /** The models this user's subscription offers. No quota is reported: it is unknown. */
  listModels(options?: { readonly signal?: AbortSignal }): Promise<DiscoveryResponse>;
}

type CopilotDispatchOutcome<Value> =
  | { readonly ok: true; readonly value: Value }
  | {
      readonly ok: false;
      readonly reason: CopilotRefusalReason;
      readonly failure?: ProviderFailureCode;
    };

/** What only this package may do with a binding: use the token. Never exported from the package. */
export interface CopilotBindingAccess {
  readonly directories: CopilotDirectories;
  readonly createClient: CopilotConnectionBindingOptions['createClient'];
  /**
   * Admits the connection and runs `run` once with the token. A `ProviderFailure` thrown from
   * `run` is recorded by the host; `run` returns for everything that must not be recorded.
   */
  dispatch<Value>(run: (token: string) => Promise<Value>): Promise<CopilotDispatchOutcome<Value>>;
  /** `check`, also refusing a token that is no longer the one the turn was started with. */
  checkToken(token: string): ReturnType<CopilotConnectionBinding['check']>;
}

const accesses = new WeakMap<CopilotConnectionBinding, CopilotBindingAccess>();

/** The token-holding half of a binding this module made, or `undefined` for any other object. */
export function accessOf(binding: CopilotConnectionBinding): CopilotBindingAccess | undefined {
  return accesses.get(binding);
}

const workloads: readonly string[] = ['interactive', 'unattended'];
/** `saas` is absent: hosted use is refused. */
const environments: readonly string[] = ['user-installation', 'customer-worker'];
/** User tokens only: OAuth, GitHub App user and fine-grained personal. */
const tokenPrefixes = ['gho_', 'ghu_', 'github_pat_'];

function ownText(source: object, field: string): string {
  const value = Object.hasOwn(source, field) ? Reflect.get(source, field) : undefined;
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The Copilot connection request needs a "${field}".`);
  }
  return value;
}

/** Copies a claim before the first await, reading own properties only and checking each. */
function snapshotRequest(input: unknown): AdmissionRequest {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('The Copilot connection request must be an object.');
  }
  const workload = ownText(input, 'workload');
  const environment = ownText(input, 'environment');
  if (!workloads.includes(workload)) {
    throw new TypeError('The Copilot connection request names an unknown "workload".');
  }
  if (!environments.includes(environment)) {
    throw new TypeError('The Copilot connection request names a refused "environment".');
  }
  return Object.freeze({
    principal: ownText(input, 'principal'),
    workspace: ownText(input, 'workspace'),
    operation: ownText(input, 'operation'),
    deployment: ownText(input, 'deployment'),
    workload: workload as AdmissionRequest['workload'],
    environment: environment as AdmissionRequest['environment'],
    mode: ownText(input, 'mode') as AdmissionRequest['mode'],
    billing: ownText(input, 'billing') as AdmissionRequest['billing'],
    selectionId: ownText(input, 'selectionId'),
  });
}

function connectionOf(input: unknown, request: AdmissionRequest): ModelConnection {
  const parsed = parseModelConnection(input);
  if (!parsed.ok) {
    throw new TypeError(
      `The Copilot connection is malformed: ${parsed.issues.map((issue) => `${issue.code} ${issue.path}`).join(', ')}.`,
    );
  }
  const connection: ModelConnection = Object.freeze({ ...parsed.value });
  if (request.mode !== connection.auth || request.billing !== connection.billing) {
    throw new TypeError('The Copilot connection request contradicts the connection it names.');
  }
  if (connection.auth !== 'plan') {
    throw new TypeError('The Copilot connection needs the "plan" mode.');
  }
  if (connection.billing !== 'plan') {
    throw new TypeError('The Copilot connection needs "plan" billing.');
  }
  if (connection.owner !== 'user') {
    throw new TypeError('The Copilot connection needs a "user" owner.');
  }
  if (connection.purpose !== 'agent-harness') {
    throw new TypeError('The Copilot connection needs the "agent-harness" purpose.');
  }
  if (connection.runtime === 'hosted') {
    throw new TypeError('The Copilot connection refuses the "hosted" runtime.');
  }
  return connection;
}

function stateDirectoryOf(value: unknown): string {
  if (typeof value === 'string' && isAbsolute(value)) {
    try {
      if (statSync(value).isDirectory()) return value;
    } catch {
      // Reported below, without the path.
    }
  }
  throw new TypeError('The Copilot connection needs an absolute, existing "stateDirectory".');
}

const unavailable = {
  reason: 'runtime-unavailable',
  failure: 'runtime-unavailable',
} as const;

type ModelsAnswer =
  | { readonly response: DiscoveryResponse }
  | { readonly reason: CopilotRefusalReason; readonly failure?: ProviderFailureCode };

/** One client: started, its identity confirmed, asked for its models and stopped. */
async function askForModels(
  access: Pick<CopilotBindingAccess, 'createClient' | 'directories'>,
  account: string,
  token: string,
  signal: AbortSignal | undefined,
  authorized: () => ReturnType<CopilotConnectionBinding['check']>,
): Promise<ModelsAnswer> {
  let client: CopilotClientPort | undefined;
  let starting: Promise<void> | undefined;
  const aborted = Promise.withResolvers<never>();
  aborted.promise.catch(() => undefined);
  const abort = (): void => aborted.reject(new Error('aborted'));
  signal?.addEventListener('abort', abort, { once: true });
  const until = <Value>(work: Promise<Value>): Promise<Value> =>
    Promise.race([work, aborted.promise]);
  let started = false;
  try {
    await createDirectoriesFor(access.directories);
    // The last wait before a client is started with the token.
    const before = await authorized();
    if (!before.ok) return { reason: before.reason };
    signal?.throwIfAborted();
    client = access.createClient(clientOptions(token, access.directories));
    starting = client.start();
    await until(starting);
    started = true;
    const identity = identityOf(await until(client.getAuthStatus()), account);
    if (identity === 'unauthenticated') throw new ProviderFailure('reauthorize');
    if (identity === 'mismatch') return { reason: 'identity-mismatch', failure: 'account-changed' };
    if (identity === 'unreadable') return unavailable;
    const models = modelsOf(await until(client.listModels()));
    const parsed = parseDiscoveryResponse({ models, health: 'healthy' }, Date.now());
    // A sign-out while the runtime answered: its list is not passed on.
    const after = await authorized();
    if (!after.ok) return { reason: after.reason };
    return parsed.ok ? { response: parsed.value } : unavailable;
  } catch (error) {
    if (error instanceof ProviderFailure) throw error;
    return unavailable;
  } finally {
    signal?.removeEventListener('abort', abort);
    const running = client;
    if (running !== undefined) {
      const stop = (): Promise<void> => running.forceStop().catch(() => undefined);
      // At once, so a start that never settles leaves no process holding the token.
      const stopped = stop();
      // A client still starting is not waited on, and is stopped again when it arrives.
      if (started) await stopped;
      else void starting?.then(stop, stop);
    }
  }
}

/**
 * Binds Copilot work to the connection revision the host authorized. Only one user's own plan, for
 * an `agent-harness` purpose, on a runtime the host owns, is accepted. Throws a `TypeError` naming
 * a field, never a value, for anything else.
 */
export function createCopilotConnectionBinding(
  options: CopilotConnectionBindingOptions,
): CopilotConnectionBinding {
  const { admission, readEpoch, createClient } = options;
  if (typeof admission?.admit !== 'function' || typeof admission.dispatch !== 'function') {
    throw new TypeError('The Copilot connection binding needs an "admission".');
  }
  if (typeof readEpoch !== 'function') {
    throw new TypeError('The Copilot connection binding needs a "readEpoch" function.');
  }
  if (typeof createClient !== 'function') {
    throw new TypeError('The Copilot connection binding needs a "createClient" function.');
  }
  const request = snapshotRequest(options.request);
  const connection = connectionOf(options.connection, request);
  if (typeof options.account !== 'string' || options.account === '') {
    throw new TypeError('The Copilot connection binding needs an "account".');
  }
  // GitHub logins ignore case, so one person has one set of directories and one saved state.
  const account = options.account.toLowerCase();
  const directories = directoriesOf(
    stateDirectoryOf(options.stateDirectory),
    connection.id,
    account,
  );

  const authorizedEpoch: Promise<string | number> = (async () => readEpoch())();
  authorizedEpoch.catch(() => undefined);

  async function admit(
    usedToken: string | undefined,
  ): ReturnType<CopilotConnectionBinding['check']> {
    try {
      const expected = await authorizedEpoch;
      if ((await readEpoch()) !== expected) return { ok: false, reason: 'epoch-changed' };
      const admitted = await admission.admit(connection, request);
      if (!admitted.ok) return { ok: false, reason: admitted.record.reason as AdmissionReason };
      const { handle } = admitted;
      if (
        handle.connectionId !== connection.id ||
        handle.mode !== connection.auth ||
        handle.billing !== connection.billing ||
        handle.purpose !== connection.purpose
      ) {
        return { ok: false, reason: 'claim-mismatch' };
      }
      if (usedToken !== undefined && handle.reveal() !== usedToken) {
        return { ok: false, reason: 'stale-revision' };
      }
      if ((await readEpoch()) !== expected) return { ok: false, reason: 'epoch-changed' };
    } catch {
      return { ok: false, reason: 'authority-unavailable' };
    }
    return { ok: true };
  }

  async function dispatch<Value>(
    run: (token: string) => Promise<Value>,
  ): Promise<CopilotDispatchOutcome<Value>> {
    try {
      if ((await readEpoch()) !== (await authorizedEpoch)) {
        return { ok: false, reason: 'epoch-changed' };
      }
      let refusal: CopilotRefusalReason | undefined;
      let value: { readonly value: Value } | undefined;
      const dispatched = await admission.dispatch(connection, request, async (handle) => {
        const token = handle.reveal();
        // A sign-out while the credential was being read starts no client.
        if ((await readEpoch()) !== (await authorizedEpoch)) {
          refusal = 'epoch-changed';
          return;
        }
        if (token === undefined || !tokenPrefixes.some((prefix) => token.startsWith(prefix))) {
          refusal = 'credential-format';
          return;
        }
        value = { value: await run(token) };
      });
      if (refusal !== undefined) return { ok: false, reason: refusal };
      if (dispatched.ok && value !== undefined) return { ok: true, value: value.value };
      const { record } = dispatched;
      return record.outcome === 'failed' && record.failure !== undefined
        ? { ok: false, reason: 'provider-failure', failure: record.failure }
        : { ok: false, reason: record.reason as AdmissionReason };
    } catch {
      return { ok: false, reason: 'authority-unavailable' };
    }
  }

  const binding: CopilotConnectionBinding = Object.freeze({
    connectionId: connection.id,
    revision: connection.revision,
    account,
    check: () => admit(undefined),
    async listModels(listing: { readonly signal?: AbortSignal } = {}) {
      const { signal } = listing;
      signal?.throwIfAborted();
      const outcome = await dispatch((token) =>
        askForModels({ createClient, directories }, account, token, signal, () => admit(token)),
      );
      signal?.throwIfAborted();
      if (!outcome.ok) throw new CopilotConnectionRefusedError(outcome.reason, outcome.failure);
      const answer = outcome.value;
      if ('response' in answer) return answer.response;
      throw new CopilotConnectionRefusedError(answer.reason, answer.failure);
    },
  });

  accesses.set(binding, {
    directories,
    createClient,
    dispatch,
    checkToken: (token) => admit(token),
  });
  return binding;
}
