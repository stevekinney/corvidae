import type {
  DataAttributes,
  PadUnion,
  WithoutDataAttributes,
} from '@lostgradient/foundation/_internal/union-props.ts';
import type { Snippet } from 'svelte';
import type { HTMLAnchorAttributes, HTMLAttributes, HTMLButtonAttributes } from 'svelte/elements';
export type CardVariant = 'card' | 'well' | 'plain';
export type CardTone = 'default' | 'muted';
/**
 * The card's container treatment. `danger` is a danger-zone surface; `suggested` marks drafted
 * content that is not saved until the person confirms it, with a quiet accent text label and no
 * tint, border or pill.
 */
export type CardSurfaceTone = 'default' | 'danger' | 'suggested';
/**
 * The one edge a card draws. `none` (the default) draws neither: the surface step separates the
 * card. `border` is a hairline outline for a real panel; `shadow` is a soft shadow for a floating
 * card. A card never draws both, so there is no way to ask for both.
 */
export type CardEdge = 'none' | 'border' | 'shadow';
/** Where a card's media sits: `top` spans the card's width above the header, and `leading` sits in a column before the content. */
export type CardMediaPosition = 'top' | 'leading';
/** Controls body padding. `none` removes only body padding for flush/full-bleed content. */
export type CardPadding = 'default' | 'none';
/** Heading level for the generated card title, so the document outline stays correct. */
export type CardHeadingLevel = 2 | 3 | 4 | 5 | 6;
// COR-239: keyof Props became too complex for TypeScript to represent (TS2590) once a consumer
// type-checked this published declaration under `skipLibCheck: false` — the root element type
// (div/anchor/button) split each forwarded a FULL svelte/elements attribute interface (including
// its `data-*` index signature) as one of three differing-key-set union arms. Fix: hoist the
// attribute surface common to all three render paths into one non-union type with `data-*`
// removed (`SharedHtmlAttributes`), restore `data-*` forwarding via a single non-distributed
// `DataAttributes` intersected once, and keep only the element-SPECIFIC attributes inside the
// (padded) small union. See `src/_internal/union-props.ts` for the full mechanism. No prop was
// added, removed, widened, or narrowed — arbitrary `data-*` props are still accepted on every
// arm, exactly as before.
type SharedHtmlAttributes = WithoutDataAttributes<
  Omit<HTMLAttributes<HTMLDivElement | HTMLAnchorElement | HTMLButtonElement>, 'class' | 'onclick'>
>;

// Both the header/title-mode union AND the element-type (div/anchor/button) union below are
// intentionally written INLINE rather than through separately-named types (this file previously
// had `CardStatic`/`CardLink`/`CardButton` and `CardPlain`/`CardWithHeader`/`CardWithTitle` as
// their own named aliases; a later attempt kept only one side named). Measured: naming EITHER
// side reintroduces TS2590 once combined with `SharedHtmlAttributes` and `DataAttributes` above
// — only having both sides inline, in this order (mode union outer, element union inner), keeps
// it clean. See `src/_internal/union-props.ts`'s module doc for the general mechanism, and
// button.types.ts for a fuller writeup of this same measured quirk on a smaller (two-arm) union.
type CardDiscriminant = (
  | {
      /** Basic card with no generated header. */
      children: Snippet;
      footer?: Snippet;
      header?: never;
      actions?: never;
      title?: never;
      headingLevel?: never;
      description?: never;
    }
  | {
      /** Card with a custom header snippet — full control over header content. */
      header: Snippet;
      children: Snippet;
      footer?: Snippet;
      actions?: never;
      title?: never;
      headingLevel?: never;
      description?: never;
    }
  | {
      /** Primary heading text rendered inside the card's header region. */
      title: string;
      /**
       * Heading level for the generated title. Defaults to `3`. Set this so the
       * card title nests correctly within the surrounding document outline.
       */
      headingLevel?: CardHeadingLevel;
      /** Optional subheading rendered as a paragraph below the title inside the header. */
      description?: string;
      children: Snippet;
      footer?: Snippet;
      /**
       * Actions rendered at the end of the title row, aligned to the title's baseline. Buttons
       * inside draw at the `xs` control height, so they never make the header taller. Ignored
       * when the card is interactive (`href` or `onclick`), because a control cannot nest inside
       * the whole-card link or button.
       */
      actions?: Snippet;
      header?: never;
    }
) &
  (
    | { href?: never; onclick?: never; type?: never }
    // `media` is also an anchor attribute (a media query for the link target). The card's `media`
    // is its image slot, so the attribute is left out; kept, the two intersect to a prop no caller can pass.
    | (Omit<HTMLAnchorAttributes, keyof HTMLAttributes<HTMLAnchorElement> | 'type' | 'media'> & {
        /** Destination URL that makes the entire card an anchor. */
        href: string;
        onclick?: (event: MouseEvent) => void;
      })
    | (Omit<HTMLButtonAttributes, keyof HTMLAttributes<HTMLButtonElement> | 'type'> & {
        /** Click handler that makes the entire card a button. */
        onclick: (event: MouseEvent) => void;
        href?: never;
      })
  );

/**
 * Props for the Card component. The cinder-specific base props are inlined here (rather than
 * factored into a separate named type) so `src/api-contract.test.ts`'s AST-only checker — which
 * looks for a literal object among a top-level intersection's members — can still see them.
 */
export type CardProps = SharedHtmlAttributes &
  DataAttributes &
  PadUnion<CardDiscriminant> & {
    /** Custom class merged with `.cinder-card`. */
    class?: string;
    /** Visual container style. `card` is raised; `well` is flatter and inset; `plain` is a heading on the page with no box. */
    variant?: CardVariant;
    /**
     * The one edge the card draws: `none` (default), a `border`, or a `shadow`, never both. In light mode a
     * `none` card draws the quiet page hairline so it parts from the white page; in dark it draws nothing and
     * the surface step separates it. An interactive card strengthens whichever edge it has on hover.
     */
    edge?: CardEdge;
    /**
     * With `false`, a `card` or `well` card is one fill, the `--cinder-surface-inset` tint (the danger tint under
     * `tone="danger"`), with no line and no shadow, whatever `edge` says. A linked or clickable card deepens the
     * fill on hover and press. Forced colors keeps an edge. A `plain` card has no box, so nothing changes.
     * @default true
     */
    edged?: boolean;
    /**
     * Draw a divider rule under the header. Off by default: the header is separated from the body
     * by its surface alone, and a divider is opt-in.
     */
    headerDivider?: boolean;
    /**
     * Container treatment. `danger` renders a danger-zone surface for high-risk settings or destructive actions.
     * `suggested` marks drafted content that is not saved until confirmed: a quiet accent text label on a
     * line above the title (or at the top of the body when the card has no `title`), with no tint, border or pill.
     */
    tone?: CardSurfaceTone;
    /**
     * The words of the `suggested` label, such as "Suggested wording". Used with `tone="suggested"`.
     * @default "Suggested"
     */
    suggestedLabel?: string;
    /** Body surface treatment. `muted` renders a grey/inset body region. */
    bodyTone?: CardTone;
    /** Footer surface treatment. `muted` renders a grey/inset footer region. */
    footerTone?: CardTone;
    /** Header surface treatment. `muted` renders a grey/inset header region, for a card whose title row reads as a band over its rows. */
    headerTone?: CardTone;
    /**
     * Remove side borders/radius and bleed to the viewport edge on narrow screens. The card grows
     * by `--cinder-card-mobile-bleed` (one space-4 step by default) on each side, so the page's own
     * side padding must be at least that wide or the page scrolls sideways.
     */
    edgeToEdgeOnMobile?: boolean;
    /** Body padding. `none` leaves header and footer padding intact while making body content flush with the card edges. */
    padding?: CardPadding;
    /** An optional image or other media, drawn at a set aspect ratio at the top of the card or in a leading column. A card with no media draws no placeholder and reserves no space. */
    media?: Snippet;
    /**
     * Where the media sits: `top` spans the card above the header, `leading` is a column before the content. Used with `media`.
     * @default "top"
     */
    mediaPosition?: CardMediaPosition;
    /**
     * The aspect ratio of the media box, such as `"16 / 9"` or `1`. The media fills it and is cropped to fit. Used with `media`.
     * @default "16 / 9"
     */
    mediaAspectRatio?: string | number;
  };
