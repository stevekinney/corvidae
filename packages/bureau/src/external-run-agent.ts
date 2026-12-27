/**
 * COR-3265 — the agent an external run goes on with after a restart. A run of an agent file goes on
 * with the snapshot it started on, never with the file as it is now, so neither an edit nor another
 * sign-in can move it to an account it did not start on. A run that cannot is refused, and says why.
 *
 * @module external-run-agent
 */
import type { AnyRunnableAgent } from './agent-catalog';
import { AgentSnapshotError } from './agent-file';
import { readFileAgentBinding } from './agent-file-catalog';
import type { FileAgentRuntime } from './agent-file-runtime';

/** What the task of a run says when nothing recorded which account it started on. */
export const UNRECORDED_ACCOUNT_MESSAGE =
  'This run started before Bureau kept a record of the account that pays for it, so it can’t go on after a restart. Send the message again to start a new run.';

/** What the task of a run says when its agent would now run on another account. */
export const CHANGED_ACCOUNT_MESSAGE =
  'This run started on another account than the one its agent uses now, so it did not go on. Send the message again to start a new run.';

/** The agent a recovered external run goes on with, or why it may not. */
export type ExternalRunAgent =
  | { readonly agent: AnyRunnableAgent }
  | { readonly refused: string }
  /** There is no such agent here. */
  | undefined;

/**
 * Finds the agent of the external run `runId`. `current` is the agent of that name now, which only
 * an agent defined in code goes on with, and only for a run that recorded no agent file.
 */
export async function externalRunAgent(
  files: FileAgentRuntime | undefined,
  agentName: string,
  runId: string,
  current: AnyRunnableAgent | undefined,
): Promise<ExternalRunAgent> {
  const reference = await files?.snapshots.reference(runId);
  if (files === undefined || reference === undefined || reference.id !== agentName) {
    const filed =
      current === undefined
        ? (await files?.files.detail(agentName)) !== undefined
        : readFileAgentBinding(current) !== undefined;
    if (filed) return { refused: UNRECORDED_ACCOUNT_MESSAGE };
    return current === undefined ? undefined : { agent: current };
  }
  if (reference.resolvedModel === undefined) return { refused: UNRECORDED_ACCOUNT_MESSAGE };
  try {
    const { agent, binding } = await files.agentForRecordedRun(
      agentName,
      reference.hash,
      reference.definitionRevision,
      runId,
    );
    // The provider half says who is billed: a definition that names no payer follows the host's.
    return binding.resolvedModel === reference.resolvedModel
      ? { agent }
      : { refused: CHANGED_ACCOUNT_MESSAGE };
  } catch (error) {
    if (!(error instanceof AgentSnapshotError)) throw error;
    return { refused: error.message };
  }
}
