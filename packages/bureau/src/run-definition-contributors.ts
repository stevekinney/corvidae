/**
 * The people the agent definition of a run names (COR-3422): who last edited the exact definition
 * the run was resolved from, taken from what that resolution pinned and never from the agent as it
 * is by the time it is asked.
 *
 * @module run-definition-contributors
 */

import type { AgentDefinitionPin } from './agent-definition-pin';
import { isTryAgentName } from './agent-try';
import { type DefinitionEditor, editorOfActor } from './definition-editor';
import type { Contribution, RunContributorStore } from './run-contributors';

/** The default agent of a session run, which has no definition. */
const DEFAULT_AGENT_NAME = 'bureau';

/** The definition one run was resolved from. */
export interface AgentDefinitionUse {
  readonly agentName: string;
  /** A file agent's saved definition: its identity hash and revision. */
  readonly file?: { readonly hash: string; readonly revision: number | undefined } | undefined;
  /** A code agent's pinned plugin version and overrides. */
  readonly pin?: AgentDefinitionPin | undefined;
}

export interface AgentContributorReads {
  readonly editorOfAgent: (
    id: string,
    revision?: number,
    hash?: string,
  ) => Promise<DefinitionEditor>;
  readonly editorsOfHash: (
    id: string,
    hash: string,
  ) => Promise<readonly DefinitionEditor[] | undefined>;
  /** The person who tried the agent `name`, or `undefined` when nobody in particular did. */
  readonly authorOfTried: (name: string) => string | undefined;
  readonly runContributors: Pick<RunContributorStore, 'editorContribution' | 'unnamedContribution'>;
  readonly diagnose: (message: string, cause: unknown) => void;
}

/** Never rejects: a definition whose editors cannot be read has people who are not all known. */
export type AgentContributors = (use: AgentDefinitionUse, runId: string) => Promise<Contribution>;

export function createAgentContributors(reads: AgentContributorReads): AgentContributors {
  async function editorsOf(
    use: AgentDefinitionUse,
  ): Promise<readonly DefinitionEditor[] | undefined> {
    const { agentName, file, pin } = use;
    if (file !== undefined) {
      // With no revision the read would answer for the definition as it is now.
      if (file.revision === undefined) return undefined;
      return [await reads.editorOfAgent(agentName, file.revision, file.hash)];
    }
    if (pin?.agentOverrideHash === undefined) return undefined;
    return reads.editorsOfHash(agentName, pin.agentOverrideHash);
  }

  return async (use, runId) => {
    // A tried agent is a definition nobody saved: whoever tried it wrote it (COR-3670).
    if (isTryAgentName(use.agentName)) {
      const author = editorOfActor(reads.authorOfTried(use.agentName));
      return author === undefined
        ? reads.runContributors.unnamedContribution()
        : reads.runContributors.editorContribution([author], runId);
    }
    if (use.agentName === DEFAULT_AGENT_NAME) return [];
    try {
      return await reads.runContributors.editorContribution(await editorsOf(use), runId);
    } catch (error) {
      reads.diagnose('Could not read who edited the definition of a run.', error);
      return undefined;
    }
  };
}

/** What a resolved session agent pinned, as {@link AgentContributors} reads it. */
export function definitionUseOf(
  agentName: string,
  resolved:
    | {
        readonly agentBinding?: { readonly hash: string } | undefined;
        readonly agentPin?: AgentDefinitionPin | undefined;
        readonly definitionRevision?: number | undefined;
      }
    | undefined,
): AgentDefinitionUse {
  return {
    agentName,
    ...(resolved?.agentBinding === undefined
      ? {}
      : {
          file: {
            hash: resolved.agentBinding.hash,
            revision: resolved.definitionRevision,
          },
        }),
    ...(resolved?.agentPin === undefined ? {} : { pin: resolved.agentPin }),
  };
}
