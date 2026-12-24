import type { Snippet } from 'svelte';

type InlineConfirmSharedProps = {
  /** Label for the confirming action. */
  confirmLabel: string;
  /**
   * Accessible name of the strip's dismissing X, a quiet icon-only button; it is not visible
   * text. Defaults to `'Cancel'`.
   * @default 'Cancel'
   */
  cancelLabel?: string;
  /**
   * Marks the confirming action as destructive: the strip's confirm button and a two-press action
   * take the solid danger face, at rest and armed. An armed two-press action, destructive or not,
   * also draws a danger ring, so arming is a visible step. A non-destructive two-press action is
   * primary at rest and danger once armed. Defaults to `false`.
   * @default false
   */
  destructive?: boolean;
  /**
   * The strip sits flush inside a bordered container. At the container's start or end it drops
   * its own rule there instead of doubling the container's edge. Defaults to `false`.
   * @default false
   */
  flush?: boolean;
  /**
   * Whether the confirmation is open. Bindable, and component-owned on
   * close: confirming, clicking the dismissing X, and pressing Escape all set this
   * to `false` before calling `onConfirm`/`onCancel`, so a bound parent
   * observes the confirmation as already closed by the time either
   * callback runs—neither callback can veto or delay that close. Defaults
   * to `false`.
   * @default false
   */
  open?: boolean;
  /** Called with the new state when the strip closes itself, before `onConfirm` or `onCancel`. Not called when the parent sets `open`. */
  onOpenChange?: (open: boolean) => void;
  /** The in-flow strip (default) or a single guarded action button. */
  presentation?: 'strip' | 'two-press';
  /** Bindable armed state for two-press presentation. */
  armed?: boolean;
  /** Request identity; changing it disarms two-press presentation. */
  requestKey?: string;
  /** Disables and disarms two-press presentation. */
  disabled?: boolean;
  /** Blocks interaction while keeping the action focusable for an explanatory reason. */
  blocked?: boolean;
  /** Requires a second press; defaults to `true` in two-press presentation. */
  requiresSecondPress?: boolean;
  /** Marks the two-press action as one that changes something, so a stale `StaleRegion` makes it inert. */
  mutating?: boolean;
  /** Explicit aria-disabled value for a blocked action. */
  ariaDisabled?: boolean;
  /** Full accessible label shown after the first press. */
  armedLabel?: string;
  /**
   * The words drawn on the button once armed, when fewer than `armedLabel` ("Press again" for
   * "Press again to refund $42.00"). The button stays as wide as it was at rest, so a neighbour in
   * a row never moves, while `armedLabel` remains its accessible name; start the face with the
   * words of the name. Defaults to `armedLabel`.
   */
  armedFace?: string;
  /**
   * A shorter armed face for a narrow place, which must be the start of `armedFace` ("Press
   * again" for "Press again to refund"). The rest of the face is drawn in its own box
   * (`.cinder-inline-confirm__face-more`) and the resting button holds room for the words in
   * `data-cinder-reserve-narrow`: a host's container query hides the box and reserves the short
   * words, so the resting button pays only for what it will draw there. Where the full face is
   * more than 10 characters wider than `confirmLabel` ("Press again to approve" after "Approve"),
   * the short face is drawn and reserved at every width, so a short resting word is never a long
   * pill.
   */
  armedFaceNarrow?: string;
  /** Status text shown while the two-press action is armed. */
  armedHint?: string;
  /** Optional keyboard instruction shown beside the armed status on fine pointers. */
  armedEscapeHint?: string;
  /** Shows a loading state on the action button. */
  loading?: boolean;
  /** Accessible loading label for the action button. */
  loadingLabel?: string;
  /** Id referenced by the action button's aria-describedby. */
  ariaDescribedBy?: string;
  /** Additional content rendered below the prompt, above the confirm/cancel actions, while the confirmation is open. */
  children?: Snippet;
  /** Called when the user confirms the action, after `open` is already set to `false`. */
  onConfirm?: () => void;
  /** Called when the user cancels the action (via the dismissing X or Escape), after `open` is already set to `false`. */
  onCancel?: () => void;
  /** Additional class merged with the component's root class. */
  class?: string;
  /** Additional class merged with the two-press status hint. */
  hintClass?: string;
  /** Id assigned to the two-press status hint. */
  hintId?: string;
};

export type InlineConfirmProps = InlineConfirmSharedProps &
  (
    | {
        /** Strip confirmation prompt text. */
        presentation?: 'strip';
        prompt: string;
      }
    | {
        /** Single guarded action button without a competing Cancel action. */
        presentation: 'two-press';
        prompt?: never;
      }
  );
