import type { DiscoveryFailureCode, RefusalReason } from '@lostgradient/model-connections';

/** Why an account has to be connected before it offers a model. */
export type DisconnectedFailure = Extract<DiscoveryFailureCode, 'signed-out' | 'reauthorize'>;

/**
 * Where one connection stands. The failure and refusal codes are the model-connections package's
 * own. `pending` (a sign-in the host is still waiting on) has no code there, so the host says it.
 */
export type ModelConnectionStatus =
  | { readonly kind: 'connected' }
  | { readonly kind: 'disconnected'; readonly failure?: DisconnectedFailure }
  | { readonly kind: 'pending' }
  | { readonly kind: 'denied'; readonly reason: RefusalReason }
  | {
      readonly kind: 'refresh-failed';
      readonly failure: Exclude<DiscoveryFailureCode, DisconnectedFailure | 'refused'>;
    };

export type ModelConnectionOption = {
  /** Opaque, and unique within its connection. */
  readonly id: string;
  readonly label: string;
  /** Why this model cannot be chosen. Left out when it can. */
  readonly unavailableReason?: string;
};

/** Something the host permits on a connection. A connection offers only what is listed here. */
export type ModelConnectionAction = {
  readonly id: string;
  readonly label: string;
  readonly primary?: boolean;
  readonly disabledReason?: string;
};

export type ModelConnectionPresentation = {
  /** Opaque, and unique in the list. Two accounts of one provider differ here. */
  readonly id: string;
  readonly providerName: string;
  readonly accountLabel: string;
  readonly status: ModelConnectionStatus;
  /** Replaces the default sentence for the status. */
  readonly statusDetail?: string;
  readonly models: readonly ModelConnectionOption[];
  readonly actions?: readonly ModelConnectionAction[];
};

export type ModelConnectionSelection = {
  readonly connectionId: string;
  readonly modelId: string;
};

/** The host's current selection, with the name to show if the catalog no longer lists it. */
export type ModelConnectionSelected = ModelConnectionSelection & { readonly label?: string };

export type ModelConnectionPickerCopy = {
  readonly statusLabel: (status: ModelConnectionStatus) => string;
  readonly statusDetail: (status: ModelConnectionStatus) => string | undefined;
  readonly modelsLabel: (providerName: string, accountLabel: string) => string;
  readonly noModels: string;
  /** Why no model of a connection can be chosen while it is not connected. */
  readonly connectionUnavailable: string;
  readonly readOnly: string;
  readonly missingModel: string;
  readonly missingConnection: (modelLabel: string) => string;
};

export type ModelConnectionPickerProps = {
  /** The accessible name of the whole picker. */
  label: string;
  connections: readonly ModelConnectionPresentation[];
  selected?: ModelConnectionSelected | undefined;
  /** Left out, the picker is read-only. The host updates `selected`; the picker never does. */
  onSelect?: ((selection: ModelConnectionSelection) => void) | undefined;
  /** Left out, no connection action is drawn. */
  onAction?: ((connectionId: string, actionId: string) => void) | undefined;
  /** Makes every model unselectable, and says why. */
  selectionDisabledReason?: string | undefined;
  copy?: Partial<ModelConnectionPickerCopy> | undefined;
};
