/** What the approval Workflow and its Activities exchange. Workflow code imports this, so it stays free of runtime dependencies. */
export const approvalDefinition = 'remember-value-with-approval-v1';
export const approvalWorkflowName = 'runApprovedAgent';
export const reviseApprovalSignal = 'reviseApproval';
export const withdrawApprovalSignal = 'withdrawApproval';
/** A dispatch may have reached the provider, and nothing can say whether it did. */
export const unknownProviderOutcome = 'UnknownProviderOutcome';
/** The target and versioned serialization an approval binds. */
export const approvedActionTarget = 'example/fixture-store';
export const approvedActionVersion = '1';

export interface ToolArguments {
  readonly value: string;
}

/** One revision of the exact call a reviewer is asked about. */
export interface ApprovalSubject {
  readonly approvalId: string;
  readonly operationId: string;
  readonly runId: string;
  readonly revision: number;
  readonly toolName: string;
  readonly arguments: ToolArguments;
}

export interface ProviderReceipt {
  readonly operationId: string;
  readonly receiptId: string;
  readonly result: string;
}

export type ApprovedCallOutcome =
  | { readonly status: 'recorded'; readonly receipt: ProviderReceipt }
  /** Refused before any capacity was reserved. */
  | { readonly status: 'refused'; readonly reason: string }
  /** Capacity was reserved and nothing was dispatched. It stays held until someone releases it. */
  | { readonly status: 'held'; readonly reason: string };

export interface ApprovalActivities {
  describeApproval(subject: ApprovalSubject): Promise<{ readonly actionDigest: string }>;
  performApprovedCall(subject: ApprovalSubject): Promise<ApprovedCallOutcome>;
  /** Mark any reservation for this call uncertain. Answers whether there is a reservation. */
  holdUnreportedCall(operationId: string): Promise<boolean>;
}
