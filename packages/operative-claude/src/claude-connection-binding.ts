/**
 * One authorized connection revision, bound to one API key. The descriptor and the claim are copied
 * once; every check admits that same claim again, so a replaced connection is refused and never
 * followed to its replacement.
 *
 * @module claude-connection-binding
 */

import {
  parseModelConnection,
  type AdmissionReason,
  type AdmissionRequest,
  type ModelConnection,
  type ProviderAdmission,
  type ProviderFailureCode,
} from '@lostgradient/model-connections';

import type { ClaudeRefusalReason } from './errors';

/** What the host's own records say about the connection a turn starts under. */
export interface ClaudeConnectionBindingOptions {
  /** The host's admission, which judges the connection before every turn and records failures. */
  readonly admission: ProviderAdmission;
  /** The descriptor the turn was authorized under, with its revision. Copied at once. */
  readonly connection: ModelConnection;
  /** The admission claim, including the selection the person made. Copied at once. */
  readonly request: AdmissionRequest;
  /** A non-secret label for the account, stored in the runner's saved state. */
  readonly account: string;
  /**
   * The host's authorization epoch: it advances on every sign-out, revoke, replace and disconnect.
   * It is read once when the binding is created, and every later check is refused once the host
   * reports another. An epoch that cannot be read at creation refuses every check.
   */
  readonly readEpoch: () => Promise<string | number>;
}

/** One connection revision. Every method asks the host again. */
export interface ClaudeConnectionBinding {
  /** The connection this binding was authorized for. */
  readonly connectionId: string;
  /** The revision it was authorized at. */
  readonly revision: number;
  /** The account label the saved state carries. */
  readonly account: string;
  /** Reads the host's authorization now, against the epoch the binding was created under. */
  check(): Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: ClaudeRefusalReason }
  >;
}

type ClaudeDispatchOutcome<Value> =
  | { readonly ok: true; readonly value: Value }
  | {
      readonly ok: false;
      readonly reason: ClaudeRefusalReason;
      readonly failure?: ProviderFailureCode;
    };

/** What only this package may do with a binding: use the key. Never exported from the package. */
export interface ClaudeBindingAccess {
  /**
   * Admits the connection and runs `run` once with the key. A `ProviderFailure` thrown from `run`
   * is recorded by the host; `run` returns for everything that must not be recorded.
   */
  dispatch<Value>(run: (key: string) => Promise<Value>): Promise<ClaudeDispatchOutcome<Value>>;
  /** `check`, also refusing a key that is no longer the one the turn was started with. */
  checkKey(key: string): ReturnType<ClaudeConnectionBinding['check']>;
}

const accesses = new WeakMap<ClaudeConnectionBinding, ClaudeBindingAccess>();

/** The key-holding half of a binding this module made, or `undefined` for any other object. */
export function accessOf(binding: ClaudeConnectionBinding): ClaudeBindingAccess | undefined {
  return accesses.get(binding);
}

const workloads: readonly string[] = ['interactive', 'unattended'];
/** `saas` is absent: hosted use is refused. */
const environments: readonly string[] = ['user-installation', 'customer-worker'];
const keyPrefix = 'sk-ant-api';

function ownText(source: object, field: string): string {
  const value = Object.hasOwn(source, field) ? Reflect.get(source, field) : undefined;
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The Claude connection request needs a "${field}".`);
  }
  return value;
}

/** Copies a claim before the first await, reading own properties only and checking each. */
function snapshotRequest(input: unknown): AdmissionRequest {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError('The Claude connection request must be an object.');
  }
  const workload = ownText(input, 'workload');
  const environment = ownText(input, 'environment');
  if (!workloads.includes(workload)) {
    throw new TypeError('The Claude connection request names an unknown "workload".');
  }
  if (!environments.includes(environment)) {
    throw new TypeError('The Claude connection request names a refused "environment".');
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

/**
 * Binds a Claude turn to the connection revision the host authorized. Only an API key billed to
 * that key, for an `agent-harness` purpose, on a runtime the host owns, is accepted. Throws a
 * `TypeError` naming a field, never a value, for anything else.
 */
export function createClaudeConnectionBinding(
  options: ClaudeConnectionBindingOptions,
): ClaudeConnectionBinding {
  const { admission, readEpoch } = options;
  if (typeof admission?.admit !== 'function' || typeof admission.dispatch !== 'function') {
    throw new TypeError('The Claude connection binding needs an "admission".');
  }
  if (typeof readEpoch !== 'function') {
    throw new TypeError('The Claude connection binding needs a "readEpoch" function.');
  }
  const parsed = parseModelConnection(options.connection);
  if (!parsed.ok) {
    throw new TypeError(
      `The Claude connection is malformed: ${parsed.issues.map((issue) => `${issue.code} ${issue.path}`).join(', ')}.`,
    );
  }
  const connection: ModelConnection = Object.freeze({ ...parsed.value });
  const request = snapshotRequest(options.request);
  const account = options.account;
  if (typeof account !== 'string' || account === '') {
    throw new TypeError('The Claude connection binding needs an "account" label.');
  }
  if (request.mode !== connection.auth || request.billing !== connection.billing) {
    throw new TypeError('The Claude connection request contradicts the connection it names.');
  }
  if (connection.auth !== 'api-key') {
    throw new TypeError('The Claude connection needs the "api-key" mode.');
  }
  if (connection.billing !== 'api-key') {
    throw new TypeError('The Claude connection needs "api-key" billing.');
  }
  if (connection.purpose !== 'agent-harness') {
    throw new TypeError('The Claude connection needs the "agent-harness" purpose.');
  }
  if (connection.runtime === 'hosted') {
    throw new TypeError('The Claude connection refuses the "hosted" runtime.');
  }

  const authorizedEpoch: Promise<string | number> = (async () => readEpoch())();
  authorizedEpoch.catch(() => undefined);

  async function admit(usedKey: string | undefined): ReturnType<ClaudeConnectionBinding['check']> {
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
      if (usedKey !== undefined && handle.reveal() !== usedKey) {
        return { ok: false, reason: 'stale-revision' };
      }
      if ((await readEpoch()) !== expected) return { ok: false, reason: 'epoch-changed' };
    } catch {
      return { ok: false, reason: 'authority-unavailable' };
    }
    return { ok: true };
  }

  const binding: ClaudeConnectionBinding = Object.freeze({
    connectionId: connection.id,
    revision: connection.revision,
    account,
    check: () => admit(undefined),
  });

  accesses.set(binding, {
    checkKey: (key) => admit(key),
    async dispatch<Value>(
      run: (key: string) => Promise<Value>,
    ): Promise<ClaudeDispatchOutcome<Value>> {
      try {
        if ((await readEpoch()) !== (await authorizedEpoch)) {
          return { ok: false, reason: 'epoch-changed' };
        }
        let refusal: ClaudeRefusalReason | undefined;
        let value: { readonly value: Value } | undefined;
        const dispatched = await admission.dispatch(connection, request, async (handle) => {
          const key = handle.reveal();
          if (key === undefined || !key.startsWith(keyPrefix)) {
            refusal = 'credential-format';
            return;
          }
          value = { value: await run(key) };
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
    },
  });
  return binding;
}
