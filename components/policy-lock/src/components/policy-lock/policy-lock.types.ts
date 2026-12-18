import type { HTMLAttributes } from 'svelte/elements';
export interface PolicyLockSchemaProps {
  /** Stable id for the lock explanation. */
  id: string;
  /** Required explanation of why the setting is managed. */
  reason: string;
  /** Name of the policy source, when the host can name it. */
  source?: string;
  /** Policy scope, rendered as a Badge when non-empty—`scope=""` renders nothing, the same as omitted (`{#if scope}`). */
  scope?: string;
  /** Accessible name of the lock button. Name what is locked ("Retention policy") when a form carries several locks, so they are not all announced alike. Defaults to "Policy details". */
  label?: string;
  /** Write the reason beside the lock instead of only in the tooltip, so touch users and anyone who never hovers can read why a setting is managed. */
  reasonVisible?: boolean;
  /** Additional class merged with the component's root class. */
  class?: string;
}
export type PolicyLockProps = Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'id'> & {
  /** Stable id for the lock explanation. */
  id: string;
  /** Required explanation of why the setting is managed. */
  reason: string;
  /** Name of the policy source, when the host can name it. */
  source?: string;
  /** Policy scope, rendered as a Badge when non-empty—`scope=""` renders nothing, the same as omitted (`{#if scope}`). */
  scope?: string;
  /** Accessible name of the lock button. Name what is locked ("Retention policy") when a form carries several locks, so they are not all announced alike. Defaults to "Policy details". */
  label?: string;
  /** Write the reason beside the lock instead of only in the tooltip, so touch users and anyone who never hovers can read why a setting is managed. */
  reasonVisible?: boolean;
  /** Additional class merged with the component's root class. */
  class?: string;
};
