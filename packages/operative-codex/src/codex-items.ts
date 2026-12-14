import type { ThreadItem } from '@lostgradient/codex-app-server';
import type { ExternalTurnEvent } from '@lostgradient/operative';

/** The most characters one progress message holds. */
const PROGRESS_MESSAGE_LIMIT = 500;

/** The most items a result lists; the rest are counted in `truncatedItems`. */
export const RESULT_ITEM_LIMIT = 200;

/** What a result keeps of one completed item: never its output, a diff or a delta. */
export type CodexItemSummary =
  | { readonly id: string; readonly type: string }
  | {
      readonly id: string;
      readonly type: 'commandExecution';
      readonly command: string;
      readonly exitCode: number | null;
      readonly status: string;
    }
  | {
      readonly id: string;
      readonly type: 'fileChange';
      readonly paths: readonly string[];
      readonly status: string;
    };

/** The item as a result lists it: `{ id, type }`, plus what a command or a file change adds. */
export function summarizeItem(item: ThreadItem): CodexItemSummary {
  if (item.type === 'commandExecution') {
    return {
      id: item.id,
      type: item.type,
      command: item.command,
      exitCode: item.exitCode,
      status: item.status,
    };
  }
  if (item.type === 'fileChange') {
    return {
      id: item.id,
      type: item.type,
      paths: item.changes.map((change) => change.path),
      status: item.status,
    };
  }
  return { id: item.id, type: item.type };
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** One line for a person following the call: what the completed item was, at most 500 characters. */
export function progressMessageOf(item: ThreadItem): string {
  const summary = summarizeItem(item);
  if ('command' in summary) {
    const outcome = summary.exitCode === null ? summary.status : `exit ${summary.exitCode}`;
    return clip(`Ran ${summary.command} → ${outcome}`, PROGRESS_MESSAGE_LIMIT);
  }
  if ('paths' in summary) {
    const verb = summary.status === 'completed' ? 'Edited' : 'Couldn’t edit';
    return clip(`${verb} ${summary.paths.join(', ')}`, PROGRESS_MESSAGE_LIMIT);
  }
  if (item.type === 'agentMessage') return clip(item.text, PROGRESS_MESSAGE_LIMIT);
  return clip(`Completed ${summary.type}`, PROGRESS_MESSAGE_LIMIT);
}

/** Projects completed command output and patches into the host's existing tool transcript. */
export function sessionToolOf(
  item: ThreadItem,
): Extract<ExternalTurnEvent, { type: 'tool' }> | undefined {
  if (item.type === 'commandExecution') {
    return {
      type: 'tool',
      call: {
        id: item.id,
        name: 'codex:command',
        arguments: { command: item.command, directory: item.cwd },
      },
      outcome:
        item.status === 'completed' && (item.exitCode === 0 || item.exitCode === null)
          ? 'success'
          : 'error',
      output: {
        output: clip(item.aggregatedOutput ?? '', 64_000),
        exitCode: item.exitCode,
        status: item.status,
        durationMs: item.durationMs,
      },
    };
  }
  if (item.type !== 'fileChange') return undefined;
  return {
    type: 'tool',
    call: {
      id: item.id,
      name: 'codex:file-change',
      arguments: {
        paths: item.changes.slice(0, 100).map(({ path }) => path),
      },
    },
    outcome: item.status === 'completed' ? 'success' : 'error',
    output: {
      changes: item.changes.slice(0, 100).map(({ path, diff, kind }) => ({
        path,
        kind,
        diff: clip(diff, 16_000),
      })),
      status: item.status,
    },
  };
}

/** Bounded activity for the person watching the child, outside the model's tool result. */
export function progressCheckpointOf(item: ThreadItem, running = false) {
  switch (item.type) {
    case 'commandExecution':
      return {
        id: item.id,
        kind: 'command',
        running,
        durationMs: running ? undefined : (item.durationMs ?? undefined),
        detail:
          running || item.aggregatedOutput === null ? undefined : clip(item.aggregatedOutput, 8000),
      };
    case 'fileChange': {
      const diff = item.changes
        .map(
          (change) => `--- ${change.path}
${change.diff}`,
        )
        .join('\n');
      const lines = item.changes.flatMap((change) => change.diff.split('\n'));
      return {
        id: item.id,
        kind: 'file',
        detail: clip(diff, 8000),
        added: lines.filter((line) => line.startsWith('+') && !line.startsWith('+++ ')).length,
        removed: lines.filter((line) => line.startsWith('-') && !line.startsWith('--- ')).length,
      };
    }
    case 'agentMessage':
      return { id: item.id, kind: 'message' };
    default:
      return { id: item.id };
  }
}

/** Projects completed command output and patches into the host's existing tool transcript. */
export function sessionToolOf(
  item: ThreadItem,
): Extract<ExternalTurnEvent, { type: 'tool' }> | undefined {
  if (item.type === 'commandExecution') {
    return {
      type: 'tool',
      call: {
        id: item.id,
        name: 'codex:command',
        arguments: { command: item.command, directory: item.cwd },
      },
      outcome:
        item.status === 'completed' && (item.exitCode === 0 || item.exitCode === null)
          ? 'success'
          : 'error',
      output: {
        output: clip(item.aggregatedOutput ?? '', 64_000),
        exitCode: item.exitCode,
        status: item.status,
        durationMs: item.durationMs,
      },
    };
  }
  if (item.type !== 'fileChange') return undefined;
  return {
    type: 'tool',
    call: {
      id: item.id,
      name: 'codex:file-change',
      arguments: {
        paths: item.changes.slice(0, 100).map(({ path }) => path),
      },
    },
    outcome: item.status === 'completed' ? 'success' : 'error',
    output: {
      changes: item.changes.slice(0, 100).map(({ path, diff, kind }) => ({
        path,
        kind,
        diff: clip(diff, 16_000),
      })),
      status: item.status,
    },
  };
}
