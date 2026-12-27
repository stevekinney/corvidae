/**
 * What a host says about its Workers. Every value is one a person may see: display labels, opaque
 * identifiers, a time and whether new work may go there. There is no field for an address,
 * configuration or a credential; the host maps its own records to these.
 */

import type { EmptyStateAction, StatusDotStatus } from '@lostgradient/cinder';
import type { Snippet } from 'svelte';

/**
 * How a Worker stands, as the host knows it. `offline` reads "Disconnected". `stale` is the host's
 * judgment, not a clock here. A value outside this list is treated as `unknown`.
 */
export type WorkerStatus = 'connected' | 'draining' | 'offline' | 'revoked' | 'stale' | 'unknown';

/** Where a Worker's work runs. */
export type WorkerExecutionLocation = {
  readonly kind: 'this-computer' | 'own-server' | 'hosted' | 'unknown';
  /** A name a person gave the place, such as "Studio desktop". Never an address. */
  readonly label?: string | undefined;
};

export type WorkerCapability = {
  /** Opaque. */
  readonly id: string;
  readonly label: string;
};

/** Something the host permits on a Worker. The host confirms and performs it. */
export type WorkerAction = {
  /** Unique within its Worker: it keeps a focused button from becoming another action. */
  readonly id: string;
  readonly label: string;
  readonly primary?: boolean | undefined;
  /** Removes or destroys something: the button draws as ghost-danger, even when also `primary`. */
  readonly destructive?: boolean | undefined;
  /** A decorative icon drawn before the label. Give a destructive action one. */
  readonly icon?: Snippet | undefined;
  /** Present, the action cannot be chosen. The row shows why. */
  readonly disabledReason?: string | undefined;
};

/** Whether the host would send new work to a Worker, and if not, why. */
export type WorkerEligibility =
  { readonly kind: 'eligible' } | { readonly kind: 'ineligible'; readonly reason: string };

export type WorkerPresentation = {
  /** Opaque, unique in the list, and safe to show: it is what tells two same-named Workers apart. */
  readonly id: string;
  /** Untrusted display text. */
  readonly name: string;
  readonly status: WorkerStatus;
  /**
   * The host's own words and dot tone in place of the status's, for what a connection state cannot
   * say, such as "Finishing setup". Display only: `status` still decides whether the Worker can be
   * chosen, its actions and its other text. A blank label or an unknown tone says the status.
   */
  readonly standing?: { readonly label: string; readonly tone: StatusDotStatus } | undefined;
  /**
   * Only a connected Worker that is `eligible` can be chosen. Left out, it cannot. A `reason` is
   * shown for any Worker that takes no new work.
   */
  readonly eligibility?: WorkerEligibility | undefined;
  /** Left out when the host does not know it. */
  readonly location?: WorkerExecutionLocation | undefined;
  /** Epoch milliseconds. Left out when the host never heard from it. */
  readonly lastSeenAt?: number | undefined;
  /** Left out when the host does not know them; empty when the Worker offers none. */
  readonly capabilities?: readonly WorkerCapability[] | undefined;
  /** The viewer may look at this Worker and change nothing about it. */
  readonly readOnly?: boolean | undefined;
  readonly actions?: readonly WorkerAction[] | undefined;
};

export type WorkerListCopy = {
  readonly statusLabel: (status: WorkerStatus) => string;
  readonly locationLabel: (kind: WorkerExecutionLocation['kind']) => string;
  /** Comes before the time the Worker was last heard from. */
  readonly lastSeen: string;
  readonly neverSeen: string;
  /** The host gave a time that is not one. */
  readonly unknownLastSeen: string;
  /** Comes before the capability labels. */
  readonly capabilities: string;
  readonly unknownCapabilities: string;
  readonly noCapabilities: string;
  readonly available: string;
  readonly unavailable: string;
  /** What a draining Worker says in place of `unavailable`. */
  readonly draining: string;
  readonly choose: string;
  /** The chosen Worker's button, or its status line when it has none. */
  readonly chosen: string;
  /** Why an action is disabled, when the host's reason is empty. */
  readonly actionUnavailable: string;
  readonly readOnly: string;
  readonly emptyTitle: string;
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
  /** Said under the title when there are no Workers. */
  emptyDescription?: string | undefined;
  /** The one thing to do when there are no Workers. */
  emptyAction?: EmptyStateAction | undefined;
  /**
   * Whether a row says that something is not known when its Worker is given without a location, a
   * last-seen time, an eligibility or, once connected, its capabilities. `false` leaves each of
   * them out of the row, for Workers whose host never records it.
   * @default true
   */
  unreportedVisible?: boolean | undefined;
  copy?: Partial<WorkerListCopy> | undefined;
};
