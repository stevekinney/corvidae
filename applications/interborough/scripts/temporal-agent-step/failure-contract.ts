export const unknownProviderOutcome = 'FixtureProviderOutcomeUnknown';

export interface OperationRequest {
  readonly id: string;
  readonly policy: 'reuse-provider-receipt' | 'require-reconciliation';
}

export interface ProviderReceipt {
  readonly operationId: string;
  readonly receiptId: string;
}

export type OperationOutcome =
  | { readonly status: 'recorded'; readonly receipt: ProviderReceipt }
  | { readonly status: 'needs-reconciliation'; readonly operationId: string };
