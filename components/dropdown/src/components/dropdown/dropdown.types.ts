import type { Placement } from '@floating-ui/dom';
import type { AnchoredOverlayWidthMode } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
import type {
  DataAttributes,
  PadUnion,
  WithoutDataAttributes,
} from '@lostgradient/foundation/_internal/union-props.ts';
import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
export type DropdownPlacement = 'top-start' | 'top-end' | 'bottom-start' | 'bottom-end';
export type DropdownContext = {
  get menuId(): string;
  get isOpen(): boolean;
  get supportsPopover(): boolean;
  readonly anchorElement?: HTMLElement | null | undefined;
  readonly fallbackAnchorElement?: HTMLElement | null | undefined;
  readonly fallbackPositionStyle?: string | undefined;
  readonly fallbackPositionReady?: boolean | undefined;
  readonly fallbackPlacement?: Placement | undefined;
  readonly widthMode?: AnchoredOverlayWidthMode | undefined;
  readonly initialFocus?: 'first' | 'last' | 'none' | undefined;
  /**
   * `true` while the menu should dock to the bottom edge as a sheet instead of
   * anchoring to its trigger. Only Dropdown sets it (from its `sheetBelow`).
   */
  readonly sheet?: boolean | undefined;
  /**
   * Set until a script takes over the menu the server drew, to the `sheetBelow` width (`''` when
   * it never docks). The menu carries it, and the stylesheet places a served menu by it. Only
   * Dropdown sets it.
   */
  readonly servedSheetBelow?: string | undefined;
  close: () => void;
  focusTrigger: () => void;
};
// COR-239: keyof Props became too complex for TypeScript to represent (TS2590) once a consumer
// type-checked this published declaration under `skipLibCheck: false` — even though both arms
// shared the SAME `HTMLAttributes<HTMLDivElement>`-derived base, that base still carried the
// `data-*` index signature, and the two arms otherwise differ (`id`/`trigger`/`children`
// optionality). Fix: strip `data-*` from the shared base (`SharedHtmlAttributes`), restore it via
// a single non-distributed `DataAttributes` intersected once, and keep only the two arms' own
// differing fields inline (not through named types — measured to reintroduce TS2590; see
// `src/_internal/union-props.ts` and button.types.ts/card.types.ts for the general mechanism and
// a fuller writeup). No prop was added, removed, widened, or narrowed — arbitrary `data-*` props
// are still accepted on every arm, exactly as before.
type SharedHtmlAttributes = WithoutDataAttributes<Omit<HTMLAttributes<HTMLDivElement>, 'class'>>;

type DropdownDiscriminant =
  | {
      /** HTML id applied to the dropdown root element. Auto-generated when omitted. */
      id?: string;
      /** Controls the open state of the dropdown menu; bindable for controlled usage. */
      open?: boolean;
      /** Called with the new state when the menu opens or closes itself. Not called when the parent sets `open`. */
      onOpenChange?: (open: boolean) => void;
      /**
       * Preferred menu placement relative to the trigger. Default `bottom-start`.
       * The rendered menu may still flip to stay within the viewport.
       */
      placement?: DropdownPlacement;
      trigger: Snippet;
      children: Snippet;
    }
  | {
      id: string;
      children?: Snippet;
      trigger?: never;
      open?: never;
      onOpenChange?: never;
      /**
       * Preferred menu placement relative to the trigger. Default `bottom-start`.
       * The rendered menu may still flip to stay within the viewport.
       */
      placement?: DropdownPlacement;
    };

/**
 * Props for the Dropdown component. The cinder-specific base props are inlined here (rather than
 * factored into a separate named type) so `src/api-contract.test.ts`'s AST-only checker — which
 * looks for a literal object among a top-level intersection's members — can still see them.
 */
export type DropdownProps = SharedHtmlAttributes &
  DataAttributes &
  PadUnion<DropdownDiscriminant> & {
    /** Additional class names merged with the component's root class. */
    class?: string;
    /**
     * Viewport width below which the menu docks to the bottom edge as a sheet,
     * with the bottom Drawer's geometry, instead of anchoring to its trigger.
     * Keyboard, focus, and dismissal behave exactly as when anchored. A simple
     * CSS length such as `'640px'`, or `false` to always anchor. Default
     * `'640px'`.
     */
    sheetBelow?: string | false;
  };
