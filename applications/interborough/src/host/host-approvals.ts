/**
 * Who answers the approvals of a run an API key began: a person who manages the workspace, for 24
 * hours. On a one-person host that is its owner, who is notified; on a host with members, any
 * administrator, and nobody is. Every other run's approvals stay with the run's own owner.
 *
 * A call an A2A caller's run waits on is canceled, with its task, once its agent stops being shared
 * or no A2A key works. {@link HostApprovals.watch} looks when either may have changed and at start;
 * the last key's expiry fires nothing, so the next decision or start finds it.
 */
import type { Principal } from '@lostgradient/backchannel';
import {
  type AgentDefinitions,
  type ApprovalAuthority,
  type ApprovalRun,
  type Bureau,
  isWithdrawnFromA2A,
  type WorkspaceMembershipOptions,
} from '@lostgradient/bureau';

import { A2A_SUBJECT } from './a2a-authentication.ts';

/** How long a call waits for a person when an API key began its run. */
const KEY_RUN_APPROVAL_LIFETIME_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The owner of a run an A2A key began. */
const A2A_OWNER = `api-key:${encodeURIComponent(A2A_SUBJECT)}`;

type HostApprovalsDependencies = {
  /** The Bureau once it is open. Its authority is asked while it is still opening. */
  readonly bureau: () => Bureau<AgentDefinitions> | undefined;
  readonly workspace: WorkspaceMembershipOptions;
  /** The code-defined agents the host itself shares (`HostOptions.a2aAgents`). */
  readonly a2aAgents: readonly string[] | undefined;
  readonly hasUsableA2aKey: () => Promise<boolean>;
  /** Whose notifications say that such a call waits; `undefined` on a host with members. */
  readonly notifiedOwner: string | undefined;
  /** Told of a call that could not be canceled. Defaults to the console. */
  readonly warn: ((message: string) => void) | undefined;
};

/** Who answers for the runs API keys began on this host, and what closes the calls nobody may answer. */
export type HostApprovals = {
  /** The Bureau's `approvalAuthority`. */
  readonly authority: ApprovalAuthority;
  /**
   * Closes what nobody may answer. Resolves once every such call was tried, one asked for
   * while another is closing included, and never rejects: a call left open is closed when a person
   * next answers it.
   */
  close(): Promise<void>;
  /** Closes them when an agent or the settings change, until the returned function is called. */
  watch(): () => Promise<void>;
};

/** The agent that answered the caller: a run another run started belongs to the first of them. */
async function agentCalled(
  bureau: Bureau<AgentDefinitions>,
  run: ApprovalRun,
): Promise<string | undefined> {
  let agentName = run.agentName;
  let task = await bureau.tasks.get(run.runId);
  const seen = new Set([run.runId]);
  while (task?.origin?.kind === 'agent' || task?.origin?.kind === 'parent') {
    const { parentRunId } = task.origin;
    if (seen.has(parentRunId)) break;
    seen.add(parentRunId);
    task = await bureau.tasks.get(parentRunId);
    agentName = task?.agentName ?? agentName;
  }
  return agentName;
}

/** Composes the rules above over the host's directory, keys and settings. */
export function createHostApprovals(dependencies: HostApprovalsDependencies): HostApprovals {
  const { workspace, a2aAgents, hasUsableA2aKey, notifiedOwner } = dependencies;
  const warn = dependencies.warn ?? ((message: string) => console.warn(message));

  async function mayAnswer(principal: Principal): Promise<boolean> {
    if (
      principal.method === 'unauthenticated' ||
      principal.method === 'api-key' ||
      principal.method === 'connector-token'
    ) {
      return false;
    }
    // The directory is read each time, so only a member who manages the workspace as they answer may.
    const member = await workspace.resolveMembership({
      method: principal.method,
      subject: principal.subject,
    });
    return (
      member !== null &&
      member.workspaceId === workspace.workspaceId &&
      member.actorKind !== 'service' &&
      (principal.workspace === undefined || principal.workspace.actorId === member.actorId) &&
      member.capabilities.includes('workspace:use') &&
      member.capabilities.includes('workspace:manage')
    );
  }

  /** Whether the A2A caller behind `run` is cut off: its agent isn't shared, or no A2A key works. */
  async function isCutOff(bureau: Bureau<AgentDefinitions>, run: ApprovalRun): Promise<boolean> {
    // `running` is what this start applied: A2A turned off takes effect at the next one.
    const { running } = await bureau.settings.get();
    if (running['a2a.enabled'] === false || !(await hasUsableA2aKey())) return true;
    const agentName = await agentCalled(bureau, run);
    return agentName !== undefined && isWithdrawnFromA2A(bureau, agentName, a2aAgents);
  }

  const authority: ApprovalAuthority = async (run) => {
    if (run.startedBy !== 'api-key') return undefined;
    const bureau = dependencies.bureau();
    // While the Bureau opens nobody can answer yet, and what waits is looked at before anyone can.
    // One already decided or closed has nothing to cancel, so whoever may answer still reads it.
    if (
      bureau !== undefined &&
      run.decided === undefined &&
      run.owner === A2A_OWNER &&
      (await isCutOff(bureau, run))
    ) {
      return 'closed';
    }
    return {
      mayAnswer,
      lifetimeMilliseconds: KEY_RUN_APPROVAL_LIFETIME_MILLISECONDS,
      notifiedOwner,
    };
  };

  async function closeAfter(earlier: Promise<void>): Promise<void> {
    await earlier;
    try {
      await dependencies.bureau()?.internals.approvals?.closeUnanswerable();
    } catch (error) {
      const failures = error instanceof AggregateError ? error.errors : [error];
      warn(`Calls waiting on a person could not be canceled: ${failures.map(String).join('; ')}`);
    }
  }
  let closing = Promise.resolve();
  const close = (): Promise<void> => (closing = closeAfter(closing));

  return {
    authority,
    close,
    watch() {
      const bureau = dependencies.bureau();
      if (bureau === undefined) return () => closing;
      const stopSettings = bureau.settings.subscribe(({ keys }) => {
        if (keys.includes('a2a.agents')) void close();
      });
      const onDefinitions = ({ catalog }: { readonly catalog: string }): void => {
        if (catalog === 'agents') void close();
      };
      bureau.addEventListener('definitions.changed', onDefinitions);
      return () => {
        stopSettings();
        bureau.removeEventListener('definitions.changed', onDefinitions);
        return closing;
      };
    },
  };
}
