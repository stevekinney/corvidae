import type {
  ModelConnectionPickerCopy,
  ModelConnectionPresentation,
  ModelConnectionSelected,
  ModelConnectionStatus,
} from './model-connection-picker.types.ts';

function statusLabel(status: ModelConnectionStatus): string {
  switch (status.kind) {
    case 'connected':
      return 'Connected';
    case 'disconnected':
      return status.failure === 'reauthorize' ? 'Sign in again' : 'Not connected';
    case 'pending':
      return 'Waiting for sign-in';
    case 'denied':
      return 'Access denied';
    case 'refresh-failed':
      return status.failure === 'quota-exhausted' ? 'Plan limit reached' : 'Refresh failed';
  }
}

function statusDetail(status: ModelConnectionStatus): string | undefined {
  switch (status.kind) {
    case 'connected':
      return undefined;
    case 'disconnected':
      return status.failure === 'reauthorize'
        ? 'The sign-in for this account expired.'
        : 'Connect this account to use its models.';
    case 'pending':
      return 'Finish signing in to see this account’s models.';
    case 'denied':
      return 'This connection can’t be used here.';
    case 'refresh-failed':
      return status.failure === 'quota-exhausted'
        ? 'This account has reached its usage limit.'
        : 'The list of models could not be refreshed, so it may be out of date.';
  }
}

export const defaultModelConnectionPickerCopy: ModelConnectionPickerCopy = {
  statusLabel,
  statusDetail,
  modelsLabel: (providerName, accountLabel) => `${providerName} models for ${accountLabel}`,
  noModels: 'This account offers no models.',
  connectionUnavailable: 'These models can’t be chosen until the problem above is resolved.',
  readOnly: 'You can view these models but not change the choice.',
  missingModel: 'The chosen model is no longer offered.',
  missingConnection: (modelLabel) =>
    `The chosen model, ${modelLabel}, belongs to a connection that is no longer listed.`,
};

export type ModelRow = {
  readonly id: string;
  readonly label: string;
  readonly reason: string | undefined;
};

/**
 * The rows of one connection: its catalog, plus the selected model when the catalog lacks it, so an
 * unavailable choice stays in sight and nothing else takes its place.
 */
export function modelRows(
  connection: ModelConnectionPresentation,
  selected: ModelConnectionSelected | undefined,
  copy: ModelConnectionPickerCopy,
): readonly ModelRow[] {
  const rows: ModelRow[] = connection.models.map((model) => ({
    id: model.id,
    label: model.label,
    reason: model.unavailableReason,
  }));
  if (
    selected?.connectionId === connection.id &&
    !rows.some((row) => row.id === selected.modelId)
  ) {
    rows.push({
      id: selected.modelId,
      label: selected.label ?? selected.modelId,
      reason: copy.missingModel,
    });
  }
  return rows;
}
