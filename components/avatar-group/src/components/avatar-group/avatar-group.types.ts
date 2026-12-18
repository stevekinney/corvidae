import type {
  AvatarShape,
  AvatarSize,
} from '@lostgradient/avatar/components/avatar/avatar.types.ts';
import type { HTMLAttributes } from 'svelte/elements';

type AvatarGroupRootAttributes = Omit<HTMLAttributes<HTMLDivElement>, 'children'>;

export type AvatarGroupZOrder = 'first-on-top' | 'last-on-top';

/**
 * @schemaObject
 */
export type AvatarGroupItem = {
  /** Stable identifier recommended for dynamic collaborator lists. */
  id?: string;
  /** Display name used for initials, tooltip text, and accessible naming. */
  name: string;
  /** Optional avatar image source. */
  src?: string;
};

export type AvatarGroupProps = AvatarGroupRootAttributes & {
  /** Collaborators to render in the stack. */
  avatars: AvatarGroupItem[];
  /**
   * Accessible name for the avatar stack list.
   * @default "Collaborators"
   */
  label?: string;
  /**
   * Maximum visible avatars before overflow.
   * @default 5
   */
  maxVisible?: number;
  /**
   * Non-negative CSS length for the amount each item overlaps its predecessor. Omit it and the
   * overlap is 18% of the avatar size, so a stack reads at every size and shape. A larger
   * value is capped at 22% of the avatar size so initials stay legible.
   * @default "18% of the avatar size"
   */
  overlap?: string;
  /**
   * Stacking order for visible avatars.
   * @default "last-on-top"
   */
  zOrder?: AvatarGroupZOrder;
  /**
   * Size token forwarded to each visible Avatar.
   * @default "md"
   */
  size?: AvatarSize;
  /**
   * Shape forwarded to each visible Avatar.
   * @default "circle"
   */
  shape?: AvatarShape;
  /** Accessible label for the overflow indicator. */
  overflowLabel?: string;
  /** Additional class names merged with `.cinder-avatar-group`. */
  class?: string;
};

/** Cinder-specific props for the AvatarGroup component, used by the schema generator. */
export interface AvatarGroupSchemaProps {
  /** Collaborators to render in the stack. */
  avatars: AvatarGroupItem[];
  /**
   * Accessible name for the avatar stack list.
   * @default "Collaborators"
   */
  label?: string;
  /**
   * Maximum visible avatars before overflow.
   * @default 5
   */
  maxVisible?: number;
  /**
   * Non-negative CSS length for the amount each item overlaps its predecessor. Omit it and the
   * overlap is 18% of the avatar size, so a stack reads at every size and shape. A larger
   * value is capped at 22% of the avatar size so initials stay legible.
   * @default "18% of the avatar size"
   */
  overlap?: string;
  /**
   * Stacking order for visible avatars.
   * @default "last-on-top"
   */
  zOrder?: AvatarGroupZOrder;
  /**
   * Size token forwarded to each visible Avatar.
   * @default "md"
   */
  size?: AvatarSize;
  /**
   * Shape forwarded to each visible Avatar.
   * @default "circle"
   */
  shape?: AvatarShape;
  /** Accessible label for the overflow indicator. */
  overflowLabel?: string;
  /** Additional class names merged with `.cinder-avatar-group`. */
  class?: string;
}
