/**
 * The two usage examples of the README, as code a standalone host (a script, an installed Worker)
 * runs with nothing but this package, `@lostgradient/codex-app-server` and
 * `@lostgradient/model-connections`. The test for this file runs both against a fake daemon and
 * fails if either reaches an application or a plugin. It is not part of the package's entry point.
 */
import type { CodexRunOutcome } from './bound-codex-run.ts';
import type { CodexApprovalAnswer, CodexApprovalRequest } from './codex-approval-router.ts';
import type { CodexConnectionBindingOptions } from './codex-connection-binding.ts';
import type { CodexItemSummary } from './codex-items.ts';
import { createBoundCodexChildRun } from './create-bound-codex-child-run.ts';
import { createBoundCodexSession } from './create-bound-codex-session.ts';

/** What a standalone host supplies: its own runtime, admission and the connection it authorized. */
export interface StandaloneHost extends CodexConnectionBindingOptions {
  /** Asks a person (or applies the host's policy) for each approval. */
  readonly approve: (request: CodexApprovalRequest) => Promise<CodexApprovalAnswer>;
  /** Told of each completed item, as a summary. */
  readonly onItem?: (item: CodexItemSummary) => void;
}

/** Example one: two turns of one direct session, the second resuming the first's thread. */
export async function runDirectSessionExample(
  host: StandaloneHost,
  directory: string,
): Promise<readonly CodexRunOutcome[]> {
  const session = createBoundCodexSession({ ...host, directory });
  const first = await session.send('List the failing tests.').settled;
  // The next turn runs on the same thread, and is authorized again by the host.
  const second = await session.send('Fix the first one.').settled;
  return [first, second];
}

/** Example two: one delegated child in a directory the host named, stopped by an abort signal. */
export async function runDelegatedChildExample(
  host: StandaloneHost,
  directories: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<CodexRunOutcome> {
  const children = createBoundCodexChildRun({ ...host, directories });
  const child = children.start({
    task: 'Update the changelog.',
    directory: 'docs',
    ...(signal === undefined ? {} : { signal }),
  });
  return child.settled;
}
