import type { IncomingNotification } from './connection.ts';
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
  /** Bounded preview of the exact file-change item, when Codex has described it. */
  readonly fileChange?: {
    /** Every file the change touches, also those past the preview. */
    readonly fileCount: number;
    /**
     * Whether `changes` holds every file with its kind read, from the item Codex started. A preview
     * of a patch still being written, or with a file left out or unreadable, is not complete.
     */
    readonly complete: boolean;
    readonly changes: readonly {
      readonly path: string;
      readonly diff: string;
      /** Where the file moves to, when the change moves it. */
      readonly movePath?: string;
      /** Set for a file that is new or that goes away; its `diff` is then the file's content. */
      readonly kind?: 'add' | 'delete';
    }[];
  };
}

type MaybePromise<Value> = Value | Promise<Value>;

/**
 * Answers to the server's approval requests. A kind with no handler is declined: nothing is
 * accepted unless the caller says so. A handler that throws or returns something the protocol does
 * not allow is declined too, and reported through the diagnostics hook.
 */
export interface CodexApprovalHandlers {
  /** Notifies the caller when the server consumes an approval answer. */
  readonly resolved?: (requestId: ApprovalContext['requestId']) => void;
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

function fileChangeKey(params: Record<string, unknown>, itemId: unknown): string | undefined {
  const { threadId, turnId } = params;
  if (typeof threadId !== 'string' || typeof turnId !== 'string' || typeof itemId !== 'string') {
    return undefined;
  }
  return JSON.stringify([threadId, turnId, itemId]);
}

/**
 * Where a change's kind moves its file, and whether the kind is one Codex describes: an update that
 * says whether it moves the file, or an add or a delete that names no place to move to.
 */
function moveOf(kind: unknown): { readonly movePath?: string; readonly readable: boolean } {
  if (!isRecord(kind)) return { readable: false };
  const { type, move_path: target } = kind;
  if (typeof target === 'string') return { movePath: target, readable: type === 'update' };
  if (type === 'update') return { readable: target === null };
  return { readable: (type === 'add' || type === 'delete') && target == null };
}

/** Whether a change makes or removes the whole file; `undefined` for any other kind. */
function wholeFileKind(kind: unknown): 'add' | 'delete' | undefined {
  const type = isRecord(kind) ? kind['type'] : undefined;
  return type === 'add' || type === 'delete' ? type : undefined;
}

/** A notification and the approval request can arrive in one read from Codex. Capture the file
 * changes at that boundary, before an async turn iterator has a chance to consume them.
 */
export function pendingFileChanges() {
  const previews = new Map<string, NonNullable<ApprovalContext['fileChange']>>();
  return {
    observe({ method, params }: IncomingNotification) {
      if (!isRecord(params)) return;
      const item = params['item'];
      if (
        (method === 'item/started' || method === 'item/completed') &&
        (!isRecord(item) || item['type'] !== 'fileChange')
      ) {
        return;
      }
      if (
        method !== 'item/started' &&
        method !== 'item/completed' &&
        method !== 'item/fileChange/patchUpdated'
      ) {
        return;
      }
      const key = fileChangeKey(params, isRecord(item) ? item['id'] : params['itemId']);
      if (key === undefined) return;
      if (method === 'item/completed') {
        previews.delete(key);
        return;
      }
      const files: unknown = isRecord(item) ? item['changes'] : params['changes'];
      if (!Array.isArray(files)) return;
      let complete = isRecord(item) && files.length <= 32;
      const changes = files.slice(0, 32).flatMap((file: unknown) => {
        if (
          !isRecord(file) ||
          typeof file['path'] !== 'string' ||
          typeof file['diff'] !== 'string'
        ) {
          complete = false;
          return [];
        }
        const { path } = file;
        const { movePath, readable } = moveOf(file['kind']);
        const kind = wholeFileKind(file['kind']);
        if (!readable) complete = false;
        // Codex ends the patch of a move with the target that `movePath` already names.
        const ending = `\n\nMoved to: ${movePath}`;
        const diff =
          movePath !== undefined && file['diff'].endsWith(ending)
            ? file['diff'].slice(0, -ending.length)
            : file['diff'];
        return [
          {
            path,
            diff: diff.length <= 4000 ? diff : `${diff.slice(0, 3999)}…`,
            ...(movePath === undefined ? {} : { movePath }),
            ...(kind === undefined ? {} : { kind }),
          },
        ];
      });
      previews.delete(key);
      previews.set(key, { fileCount: files.length, complete, changes });
      if (previews.size > 16) {
        const earliest = previews.keys().next().value;
        if (earliest !== undefined) previews.delete(earliest);
      }
    },
    forRequest(params: unknown) {
      if (!isRecord(params)) return undefined;
      const key = fileChangeKey(params, params['itemId']);
      return key === undefined ? undefined : previews.get(key);
    },
  };
}
