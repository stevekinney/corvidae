import type { HTMLAttributes } from 'svelte/elements';

/** One signed-in session. */
export type SessionSummary = {
  /** The session's id, which its end form posts. */
  id: string;
  /** How it was signed in: `oauth`, `passkey`, `recovery-code`, `email-code` or another name. */
  method: string;
  /** The identity's provider: an issuer address, or `email`. */
  provider?: string;
  /** The provider's name as a person reads it. */
  providerLabel?: string;
  /** What signed in, such as a browser and device. */
  label: string;
  /** Roughly where it was last active. */
  place?: string;
  /** When it was last active, as an ISO 8601 time. */
  lastActiveAt: string;
  /** Whether it is the session reading the list. */
  current: boolean;
};

/** Cinder-specific props of SessionList, used by the schema generator. */
export type SessionListSchemaProps = {
  /** The person's sessions. */
  sessions: SessionSummary[];
  /** Where an end form posts: `id` for one session, `scope=others` for all the others. */
  endAction: string;
  /** Where to send the person afterwards. Every end form sends it. */
  returnTo?: string;
  /** Why the last change did not happen. It is announced. */
  error?: string;
  /** What the last change did. It is announced. */
  status?: string;
  /** Accessible name of the list. @default "Sessions" */
  label?: string;
  /** Badge of the session reading the list. @default "Current" */
  currentLabel?: string;
  /** Name of a session with an empty `label`. @default "Unnamed device" */
  unnamedLabel?: string;
  /** The words before the time a session was last active. @default "Last active" */
  lastActiveLabel?: string;
  /** Label of the button that ends every other session. @default "End all other sessions" */
  endOthersLabel?: string;
  /** The words for `passkey`. @default "Signed in with a passkey" */
  passkeyMethodLabel?: string;
  /** The words for `email-code`. @default "Signed in with an email code" */
  emailCodeMethodLabel?: string;
  /** The words for `recovery-code`. @default "Signed in with a recovery code" */
  recoveryCodeMethodLabel?: string;
  /** The words before an `oauth` session's provider. @default "Signed in with" */
  oauthMethodLabel?: string;
  /** Stands for the provider of an `oauth` session that names none. @default "a linked account" */
  linkedAccountLabel?: string;
  /** Title when there are no sessions. @default "No sessions" */
  emptyTitle?: string;
  /** Description when there are no sessions. */
  emptyDescription?: string;
  /** Spoken while a form is being sent. @default "Ending" */
  loadingStatus?: string;
};

/** Props for the SessionList component. */
export type SessionListProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> &
  SessionListSchemaProps & {
    /** The accessible name of a session's end button. Receives the session's name. */
    endLabel?: (name: string) => string;
    /** The words for any other `method`. Receives the method. */
    otherMethodLabel?: (method: string) => string;
    /** Additional class merged onto the root element. */
    class?: string;
  };
