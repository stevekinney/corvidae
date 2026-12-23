/**
 * What a host says about its Workers. Every value is one a person may see: display labels, opaque
 * identifiers, a time and whether new work may go there. There is no field for an address,
 * configuration or a credential; the host maps its own records to these.
 */

/** How a Worker stands, as the host knows it. `stale` is the host's judgment, not a clock here. */
export type WorkerStatus = 'connected' | 'draining' | 'offline' | 'revoked' | 'stale' | 'unknown';

/** Where a Worker's work runs. */
export type WorkerExecutionLocation = {
  readonly kind: 'this-computer' | 'own-server' | 'hosted' | 'unknown';
  /** A name a person gave the place, such as "Studio desktop". Never an address. */
  readonly label?: string;
};

export type WorkerCapability = {
  /** Opaque, and unique within its Worker. */
  readonly id: string;
  readonly label: string;
};

/** Something the host permits on a Worker. The host confirms and performs it. */
export type WorkerAction = {
  readonly id: string;
  readonly label: string;
  readonly primary?: boolean;
  readonly disabledReason?: string;
};

export type WorkerIneligibility = { readonly kind: 'ineligible'; readonly reason: string };

/** Whether the host would send new work to a connected Worker. */
export type WorkerEligibility = { readonly kind: 'eligible' } | WorkerIneligibility;

/** Only a connected Worker can be eligible; the other states can only say why they are not. */
type WorkerStanding =
  | { readonly status: 'connected'; readonly eligibility: WorkerEligibility }
  | {
      readonly status: Exclude<WorkerStatus, 'connected'>;
      readonly eligibility?: WorkerIneligibility;
    };

export type WorkerPresentation = WorkerStanding & {
  /** Opaque, unique in the list, and safe to show: it is what tells two same-named Workers apart. */
  readonly id: string;
  /** Untrusted display text. */
  readonly name: string;
  readonly location: WorkerExecutionLocation;
  /** Epoch milliseconds. Left out when the host never heard from it. */
  readonly lastSeenAt?: number;
  /** Left out when the host does not know them; empty when the Worker offers none. */
  readonly capabilities?: readonly WorkerCapability[];
  /** The viewer may look at this Worker and change nothing about it. */
  readonly readOnly?: boolean;
  readonly actions?: readonly WorkerAction[];
};

export type WorkerListCopy = {
  readonly statusLabel: (status: WorkerStatus) => string;
  readonly locationLabel: (kind: WorkerExecutionLocation['kind']) => string;
  /** Why a Worker in this state takes no new work, when the host gives no reason of its own. */
  readonly statusReason: (status: WorkerStatus) => string;
  readonly lastSeen: string;
  readonly neverSeen: string;
  readonly capabilities: string;
  readonly unknownCapabilities: string;
  readonly noCapabilities: string;
  readonly available: string;
  readonly unavailable: string;
  readonly chosen: string;
  readonly choose: string;
  readonly alreadyChosen: string;
  readonly readOnly: string;
  readonly empty: string;
};

export type WorkerListProps = {
  /** The accessible name of the list. */
  label: string;
  workers: readonly WorkerPresentation[];
  /** The Worker the host has chosen for new work. */
  selectedWorkerId?: string | undefined;
  /** Left out, no Worker can be chosen. The host updates `selectedWorkerId`. */
  onSelect?: ((workerId: string) => void) | undefined;
  /** Left out, no action is drawn. */
  onAction?: ((workerId: string, actionId: string) => void) | undefined;
  copy?: Partial<WorkerListCopy> | undefined;
};
