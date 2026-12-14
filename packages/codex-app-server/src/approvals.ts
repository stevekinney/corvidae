import type { CommandExecutionApprovalDecision } from './protocol/v2/CommandExecutionApprovalDecision.ts';
import type { CommandExecutionRequestApprovalParams } from './protocol/v2/CommandExecutionRequestApprovalParams.ts';
import type { FileChangeApprovalDecision } from './protocol/v2/FileChangeApprovalDecision.ts';
import type { FileChangeRequestApprovalParams } from './protocol/v2/FileChangeRequestApprovalParams.ts';

export type {
  CommandExecutionApprovalDecision,
  CommandExecutionRequestApprovalParams,
  FileChangeApprovalDecision,
  FileChangeRequestApprovalParams,
};

export interface ApprovalContext {
  /** The JSON-RPC id of the request the decision answers. */
  readonly requestId: string | number;
}

type MaybePromise<Value> = Value | Promise<Value>;

/**
 * Answers to the server's approval requests. A kind with no handler is declined: nothing is
 * accepted unless the caller says so. A handler that throws or returns something the protocol does
 * not allow is declined too, and reported through the diagnostics hook.
 */
export interface CodexApprovalHandlers {
  readonly commandExecution?: (
    params: CommandExecutionRequestApprovalParams,
    context: ApprovalContext,
  ) => MaybePromise<CommandExecutionApprovalDecision>;
  readonly fileChange?: (
    params: FileChangeRequestApprovalParams,
    context: ApprovalContext,
  ) => MaybePromise<FileChangeApprovalDecision>;
}

const FILE_CHANGE_DECISIONS: ReadonlySet<unknown> = new Set([
  'accept',
  'acceptForSession',
  'decline',
  'cancel',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFileChangeDecision(value: unknown): value is FileChangeApprovalDecision {
  return FILE_CHANGE_DECISIONS.has(value);
}

export function isCommandExecutionDecision(
  value: unknown,
): value is CommandExecutionApprovalDecision {
  if (isFileChangeDecision(value)) return true;
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const [key] = keys;
  if (key === 'acceptWithExecpolicyAmendment') {
    const amendment = value[key];
    if (!isRecord(amendment)) return false;
    const rules = amendment['execpolicy_amendment'];
    return Array.isArray(rules) && rules.every((rule) => typeof rule === 'string');
  }
  if (key === 'applyNetworkPolicyAmendment') {
    const amendment = value[key];
    if (!isRecord(amendment)) return false;
    const rule = amendment['network_policy_amendment'];
    return (
      isRecord(rule) &&
      typeof rule['host'] === 'string' &&
      (rule['action'] === 'allow' || rule['action'] === 'deny')
    );
  }
  return false;
}
