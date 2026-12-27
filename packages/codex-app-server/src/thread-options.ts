/**
 * The sandbox is set per turn, never per thread: thread-level sandbox settings are refused, and a
 * caller passes a `sandboxPolicy` to `startTurn`.
 */
import { configurationKeys } from './credential.ts';
import type { SandboxPolicy } from './protocol/v2/SandboxPolicy.ts';
import type { ThreadForkParams as ProtocolThreadForkParams } from './protocol/v2/ThreadForkParams.ts';
import type { ThreadResumeParams as ProtocolThreadResumeParams } from './protocol/v2/ThreadResumeParams.ts';
import type { ThreadStartParams as ProtocolThreadStartParams } from './protocol/v2/ThreadStartParams.ts';

/** What `thread/start` takes, without the sandbox. */
export type ThreadStartParams = Omit<ProtocolThreadStartParams, 'sandbox'>;
/** What `thread/resume` takes, without the sandbox. */
export type ThreadResumeParams = Omit<ProtocolThreadResumeParams, 'sandbox'>;
/** What `thread/fork` takes, without the sandbox. */
export type ThreadForkParams = Omit<ProtocolThreadForkParams, 'sandbox'>;

/**
 * The `sandboxPolicy` for a turn that works in its folder. It blocks the network for commands
 * inside the sandbox; a command that a person approved can run outside it.
 */
export const CODEX_WORKSPACE_SANDBOX_POLICY: SandboxPolicy = Object.freeze<SandboxPolicy>({
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
});

const THREAD_METHODS = new Set(['thread/start', 'thread/resume', 'thread/fork']);

/** The first segments of the configuration keys that decide what a thread may do. */
const REFUSED_KEYS = new Set([
  'sandbox_mode',
  'sandbox_workspace_write',
  'default_permissions',
  'permissions',
  'projects',
]);

function isRefusedKey(key: string): boolean {
  return REFUSED_KEYS.has(key.replaceAll(/["'\s]/g, '').split('.', 1)[0] ?? '');
}

const REFUSAL = 'Thread-level sandbox settings are refused. Pass a sandboxPolicy to startTurn.';

/**
 * The parameters to send for `method`. A thread request is copied as it will be serialized, so
 * what is checked is what is sent; a sandbox setting on it is a `TypeError`.
 */
export function checkedParameters(method: string, params: unknown): unknown {
  if (!THREAD_METHODS.has(method) || params === undefined) return params;
  const sent = JSON.parse(JSON.stringify(params)) as unknown;
  if (typeof sent !== 'object' || sent === null) return sent;
  const config: unknown = Object.hasOwn(sent, 'config') ? Reflect.get(sent, 'config') : undefined;
  if (
    Object.hasOwn(sent, 'sandbox') ||
    (typeof config === 'object' && config !== null && Object.keys(config).some(isRefusedKey))
  ) {
    throw new TypeError(REFUSAL);
  }
  return sent;
}

/** Refuses the same settings passed to the binary as `-c` or `--config`. */
export function assertThreadArguments(argumentList: readonly string[]): void {
  if (configurationKeys(argumentList).some(isRefusedKey)) throw new TypeError(REFUSAL);
}
