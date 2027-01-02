import type { HTMLAttributes } from 'svelte/elements';

/** One of a person's passkeys. */
export type PasskeySummary = {
  /** The passkey's id, which the remove form posts. */
  id: string;
  /** The name a person gave it. */
  name: string;
  /** Whether it is backed up and available on the person's other devices. */
  synced: boolean;
  /** Which kind of authenticator made it. Never shown. */
  authenticatorId: string;
  /** When it was added, as an ISO 8601 time. */
  createdAt: string;
  /** When it was last used, as an ISO 8601 time, if it has been used. */
  lastUsedAt?: string | null;
};

/** One way a person can sign in. */
export type WayIn = {
  /** What kind of way it is. */
  kind: 'passkey' | 'email' | 'oauth';
  /** An opaque id. A passkey's is its `PasskeySummary` id. */
  id: string;
  /** How a person reads it, such as an email address or a passkey's name. */
  label: string;
};

/** Cinder-specific props of PasskeyList, used by the schema generator. */
export type PasskeyListSchemaProps = {
  /** The person's passkeys. */
  passkeys: PasskeySummary[];
  /**
   * Every way the person can sign in, passkeys included. The entry of kind `passkey` with a
   * passkey's `id` is the one removing it takes away.
   */
  waysIn: WayIn[];
  /** Where the remove form posts the passkey's `id`. */
  removeAction: string;
  /** Where to send the person afterwards. The remove form sends it. */
  returnTo?: string;
  /** Why the last change did not happen. It is announced. */
  error?: string;
  /** What the last change did. It is announced. */
  status?: string;
  /** Accessible name of the list. @default "Passkeys" */
  label?: string;
  /** Badge of a passkey that is synced. @default "Synced" */
  syncedLabel?: string;
  /** Badge of a passkey that is not synced. @default "Not synced" */
  notSyncedLabel?: string;
  /** The words before the date a passkey was added. @default "Added" */
  addedLabel?: string;
  /** The words before the date a passkey was last used. @default "Last used" */
  lastUsedLabel?: string;
  /** Label of the add button. @default "Add a passkey" */
  addLabel?: string;
  /** The question the open confirmation asks. @default "Remove this passkey?" */
  confirmQuestion?: string;
  /** The words over the ways that would remain. @default "You can still sign in with:" */
  remainingLabel?: string;
  /** Label of the button that removes the passkey. @default "Remove passkey" */
  confirmLabel?: string;
  /** Why the only way in cannot be removed. */
  lastWayInReason?: string;
  /** Title when there are no passkeys. @default "No passkeys yet" */
  emptyTitle?: string;
  /** Description when there are no passkeys. */
  emptyDescription?: string;
  /** Spoken while the form is being sent or a passkey added. @default "Working" */
  loadingStatus?: string;
};

/** Props for the PasskeyList component. */
export type PasskeyListProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> &
  PasskeyListSchemaProps & {
    /**
     * Adds a passkey, which the component never does itself. While a returned promise is pending
     * the button shows as busy and ignores presses.
     */
    onAdd?: () => unknown;
    /** The accessible name of a passkey's remove control. Receives the passkey's name. */
    removeLabel?: (name: string) => string;
    /** The control's accessible name while the confirmation is open. Receives the passkey's name. */
    closeConfirmLabel?: (name: string) => string;
    /** Additional class merged onto the root element. */
    class?: string;
  };
