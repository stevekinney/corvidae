import type { DataAttributes, PadUnion } from '@lostgradient/foundation/_internal/union-props.ts';
import type {
  NavigationItemElementExtra,
  NavigationItemSharedHtmlAttributes,
} from '@lostgradient/navigation-item/components/navigation-item/navigation-item.types.ts';
import type { StatusDotStatus } from '@lostgradient/status-dot/components/status-dot/status-dot.types.ts';
import type { Snippet } from 'svelte';

/**
 * Props for the SideNavigationItem component.
 *
 * Forwards all NavigationItem props except `variant` — side navigation always renders the
 * vertical variant so consumers cannot accidentally introduce a tombstone (horizontal-radius)
 * focus ring inside a sidebar list.
 *
 * COR-239: this used to be `DistributiveOmit<NavigationItemProps, 'variant'> & {...}`, where the
 * distributive `T extends unknown ? Omit<T, K> : never` trick fanned the `Omit` across
 * `NavigationItemProps`'s own link/button arms so the href/button discriminant survived. Once
 * `NavigationItemProps` itself was restructured (see navigation-item.types.ts) to avoid TS2590,
 * it is a single `TSIntersectionType` at the top level rather than a naked union — the
 * distributive trick no longer has a union to distribute over, so it would silently collapse
 * back to a plain `Omit` and lose the href/button exclusivity the comment above used to warn
 * about. This file instead re-assembles the same shape directly from the pieces
 * navigation-item.types.ts now exports for this purpose, rather than post-processing the
 * already-combined `NavigationItemProps`.
 */
export type SideNavigationItemProps = NavigationItemSharedHtmlAttributes &
  DataAttributes &
  PadUnion<NavigationItemElementExtra> & {
    /** Marks this item as the currently active destination; emits `aria-current` and applies active visual styling. */
    active?: boolean;
    /**
     * Prevents interaction: removes the item from the tab order, blocks clicks, and draws the row
     * in the disabled text colour at the regular weight, so it differs from an enabled row by more
     * than colour. Give the reason with `disabledReason`. A button-form row (no `href`) needs no
     * `onclick` while this is `true`; a plain `boolean` may be `false`, so it still needs one.
     */
    disabled?: boolean;
    /**
     * The `aria-current` token emitted while `active` is true. Defaults to `'page'`,
     * which is correct for navigation bars and breadcrumb-adjacent links. Use
     * `'true'` (or another standard token such as `'step'` / `'location'`) for
     * section/view switchers, where `'page'` would mislabel the current section as
     * the current page in the browsing context.
     */
    current?: 'page' | 'step' | 'location' | 'date' | 'time' | 'true';
    /** Additional class merged onto the `.cinder-navigation-item` root element. */
    class?: string;
    /**
     * The row's label, rendered after `icon`. When `icon` is also given, a collapsed row (an icon
     * rail) hides this label visually and keeps it in the accessible name.
     */
    children: Snippet;
    /**
     * The row's icon. Giving it lets the row collapse to an icon rail: the icon stays, the label
     * stays in the accessible name, and the count or dot moves onto the icon's corner. The wrapper
     * is `aria-hidden`, so the icon is decoration and the label names the row.
     */
    icon?: Snippet;
    /**
     * The row's name as plain text ("Health", "Reviews"). It names the row when a count is
     * present ("Health, 3 need attention") and is the first part of the tooltip
     * ("Reviews, 2 need you"). Without it the row has no composed name and no tooltip.
     */
    label?: string;
    /**
     * A count of things that want attention. Zero, a negative number and `undefined` show nothing.
     * Shown as plain, muted, right-aligned text at the trailing edge of the row (never a badge), or
     * as a small dot on the icon when collapsed, unless `dot` is set; always part of the
     * accessible name when `label` is given.
     */
    count?: number;
    /**
     * A short word that marks the row as a kind of entry ("Plugin"), drawn as a neutral
     * extra-small `Badge` at the trailing edge where the count sits. It is not a count: a row that
     * sets `badge` ignores `count` and `dot`. It joins the accessible name and tooltip in lower
     * case ("Reports, plugin"), the label ends in an ellipsis before the badge, which is never
     * cut, and a collapsed row draws no badge (its tooltip carries the word).
     */
    badge?: string;
    /**
     * The words that follow the count in the accessible name and tooltip: "need you" gives
     * "Reviews, 2 need you". The count's own name is the number plus these words.
     */
    countLabel?: string;
    /**
     * The words that follow the label in the accessible name and tooltip when `count` is zero or
     * absent: "nothing needs attention" gives "Health, nothing needs attention". Without it a row
     * with no count is named by its label alone. It is never drawn, so it is no place for the
     * reason a row is disabled: use `disabledReason`, which is.
     */
    emptyLabel?: string;
    /**
     * Why the row is off ("Open a task queue first"). While `disabled` is set it is drawn under the
     * label as a second line, in the disabled colour at the extra-small size so it never reads
     * louder than the name, starting where the label's text starts, so it reads on a phone and with
     * no hover. Inside a `SideNavigation.Group` with its own `disabledReason`, a row draws this
     * only when it differs from the group's; a row with none, or the same, is described by the
     * group's reason instead. It is the row's description
     * (`aria-describedby`), and `label` stays its name. A collapsed (icon-rail) row keeps it as its
     * description and says it in the tooltip ("Workers, Open a task queue first"). Ignored while
     * the row is enabled. Pass `label` with it, or the reason joins the name.
     */
    disabledReason?: string;
    /**
     * Whether the row is drawn as an icon-rail entry. Defaults to the enclosing `Sidebar`'s collapsed
     * state, so a row follows its sidebar without being told.
     */
    collapsed?: boolean;
    /** Class merged onto the outer <li>. */
    listItemClass?: string;
  } & SideNavigationItemDot;

/**
 * The status dot and the words that say what it means. A dot is colour, and the row hides it from
 * assistive technology, so a row that draws one must also say what it stands for: `countLabel`
 * ("need attention") or `emptyLabel` ("nothing needs attention"). The type refuses a bare dot, so
 * the tooltip and the accessible name always carry the meaning.
 */
type SideNavigationItemDot =
  | {
      /**
       * A status dot shown beside the label (or on the icon when collapsed) in place of the numeric
       * count, for a row whose state is a signal and not a figure. It is hidden from assistive
       * technology, so a row that sets it must also set `countLabel` or `emptyLabel` (the type
       * requires one), which carry the meaning in the accessible name and tooltip.
       */
      dot?: undefined;
    }
  | {
      /**
       * A status dot shown beside the label (or on the icon when collapsed) in place of the numeric
       * count, for a row whose state is a signal and not a figure. It is hidden from assistive
       * technology, so the row must also set `countLabel` or `emptyLabel`, which carry the meaning
       * in the accessible name and tooltip.
       */
      dot: StatusDotStatus;
      /** The words after the count in the name and tooltip ("need attention"). */
      countLabel: string;
    }
  | {
      /** A status dot; see the arm above. */
      dot: StatusDotStatus;
      /** The words after the label when there is no count ("nothing needs attention"). */
      emptyLabel: string;
    };
