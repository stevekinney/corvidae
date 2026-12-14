import type { ThreadItem } from '@lostgradient/codex-app-server';

/** The most characters one progress message holds. */
export const PROGRESS_MESSAGE_LIMIT = 500;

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
    return clip(`Ran ${summary.command} (${outcome})`, PROGRESS_MESSAGE_LIMIT);
  }
  if ('paths' in summary) {
    return clip(`Changed ${summary.paths.join(', ')} (${summary.status})`, PROGRESS_MESSAGE_LIMIT);
  }
  if (item.type === 'agentMessage') return clip(item.text, PROGRESS_MESSAGE_LIMIT);
  return clip(`Completed ${summary.type}`, PROGRESS_MESSAGE_LIMIT);
}
