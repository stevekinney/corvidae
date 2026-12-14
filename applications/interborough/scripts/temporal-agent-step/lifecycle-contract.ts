export interface ExecutionReference {
  readonly sessionId: string;
  readonly workflowId: string;
  readonly runId: string;
}

export interface LifecycleStart {
  readonly sessionId: string;
  readonly review: { readonly id: string; readonly revision: number };
}

export type AgentCommand =
  | { readonly id: string; readonly kind: 'input'; readonly text: string }
  | {
      readonly id: string;
      readonly kind: 'approval';
      readonly reviewId: string;
      readonly revision: number;
      readonly decision: 'approve' | 'deny';
    };

export interface CommandReceipt {
  readonly commandId: string;
  readonly status: 'admitted' | 'conflict' | 'closed' | 'review-mismatch';
}

export const agentCommandName = 'agent-command';
export const admittedInputsName = 'admitted-inputs';

/** A typed tuple preserves identity across equivalent JSON objects with different key order. */
export function commandPayload(command: AgentCommand): string {
  return JSON.stringify(
    command.kind === 'input'
      ? [command.kind, command.text]
      : [command.kind, command.reviewId, command.revision, command.decision],
  );
}
