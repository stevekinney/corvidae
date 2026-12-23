<script lang="ts" module>
  export type { SideNavigationItemProps } from './side-navigation-item.types.ts';
</script>

<script lang="ts">
  import type { SideNavigationItemProps } from './side-navigation-item.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { getSidebarContext } from '../../_internal/sidebar-context.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import NavigationItem from '@lostgradient/navigation-item/components/navigation-item/navigation-item.svelte';
  import StatusDot from '@lostgradient/status-dot/components/status-dot/status-dot.svelte';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import {
    tryGetSideNavigationGroupContext,
    type SideNavigationGroupRegistration,
  } from '../_internal/side-navigation-group-context.ts';
  import './side-navigation-item.css';

  const props: SideNavigationItemProps = $props();
  const active = $derived(props.active ?? false);
  // Forward everything except the props this component owns to NavigationItem.
  const navigationItemProps = $derived.by(() => {
    const {
      listItemClass: _listItemClass,
      icon: _icon,
      label: _label,
      badge: _badge,
      count: _count,
      countLabel: _countLabel,
      emptyLabel: _emptyLabel,
      disabledReason: _disabledReason,
      'aria-describedby': _describedBy,
      dot: _dot,
      collapsed: _collapsed,
      children: _children,
      class: _class,
      ...rest
    } = props;
    return rest;
  });

  // A row follows its enclosing Sidebar unless told otherwise. Outside a Sidebar there is no
  // context and the row is expanded.
  const sidebar = getSidebarContext();
  const collapsed = $derived(props.collapsed ?? sidebar?.collapsed ?? false);

  // A badge marks the kind of entry and is not a count, so a row that has one reports no count
  // and no dot: the trailing edge holds one mark.
  const badgeWord = $derived(props.badge?.trim() ? props.badge.trim() : undefined);
  // Zero, a negative number and NaN all mean "nothing to report", so the pill never reads "0".
  const countValue = $derived(
    badgeWord === undefined &&
      props.count !== undefined &&
      Number.isFinite(props.count) &&
      props.count > 0
      ? props.count
      : undefined,
  );
  const countWords = $derived(props.countLabel?.trim() ? props.countLabel.trim() : undefined);
  const countPhrase = $derived(
    countValue === undefined
      ? undefined
      : countWords === undefined
        ? String(countValue)
        : `${countValue} ${countWords}`,
  );
  const emptyWords = $derived(props.emptyLabel?.trim() ? props.emptyLabel.trim() : undefined);
  // The count names the row ("Health, 3 need attention") so colour is never the only signal: the
  // dot and the pill are decoration over this name. With nothing to count, the row names the state
  // instead when it has words for it ("Health, nothing needs attention"), so a green dot is never
  // the only sign that all is well. A consumer's own aria-label still wins.
  const composedName = $derived(
    props.label === undefined
      ? undefined
      : badgeWord !== undefined
        ? `${props.label}, ${badgeWord.toLowerCase()}`
        : countPhrase !== undefined
          ? `${props.label}, ${countPhrase}`
          : emptyWords !== undefined
            ? `${props.label}, ${emptyWords}`
            : undefined,
  );
  // A disabled row says why on a second line under its label (COR-2665), and is described by it.
  // The label alone stays its name, so the row names itself from `label` when nothing else does:
  // its content now holds the reason too. An enabled row, or one with no reason, is unchanged.
  // In a group that states one reason for its disabled rows (COR-2680), a row that says nothing
  // else draws no line and is described by the group's reason; it draws its own only when it differs.
  const group = tryGetSideNavigationGroupContext();
  const generatedId = $props.id();
  const reasonId = `${generatedId}-reason`;
  const ownReason = $derived(
    props.disabled ? props.disabledReason?.trim() || undefined : undefined,
  );
  const groupReason = $derived(props.disabled ? group?.disabledReason : undefined);
  const reasonText = $derived(ownReason !== groupReason ? ownReason : undefined);
  const describedReasonId = $derived(
    reasonText !== undefined ? reasonId : groupReason !== undefined ? group?.reasonId : undefined,
  );
  const accessibleName = $derived(
    props['aria-label'] ?? composedName ?? (reasonText === undefined ? undefined : props.label),
  );
  const describedBy = $derived.by(() => {
    const own = props['aria-describedby'];
    // The reason is the description whenever something other than the content names the row: a
    // `label`, an `aria-label`, or the consumer's own `aria-labelledby`.
    const named = accessibleName !== undefined || props['aria-labelledby'] !== undefined;
    // The group's reason is never part of the row's content, so it describes the row either way.
    const reason = reasonText !== undefined ? (named ? reasonId : undefined) : describedReasonId;
    return (
      [own, reason].filter((value) => value !== undefined && value !== '').join(' ') || undefined
    );
  });
  // A collapsed row shows its label (and count) in a tooltip, since the label is not drawn; an
  // expanded row shows the same words as its name only when a count adds something to the label.
  // An expanded disabled row that shows its reason, its own or its group's, has every word on
  // screen, so it draws no tooltip repeating them (COR-2680). A collapsed rail row still needs one.
  const reasonShown = $derived(!collapsed && (reasonText ?? groupReason) !== undefined);
  const tooltipText = $derived(
    props.label === undefined || reasonShown
      ? undefined
      : collapsed
        ? (reasonText ?? groupReason) !== undefined
          ? `${props.label}, ${reasonText ?? groupReason}`
          : badgeWord !== undefined
            ? `${props.label}, ${badgeWord.toLowerCase()}`
            : (countPhrase ?? emptyWords) === undefined
              ? props.label
              : `${props.label}, ${countPhrase ?? emptyWords}`
        : composedName,
  );
  // The first letter of the label, drawn on an icon rail for a row that has no icon.
  const monogram = $derived(
    props.icon === undefined ? Array.from(props.label?.trim() ?? '')[0]?.toUpperCase() : undefined,
  );
  // A rail row has a glyph: the consumer's icon, or the monogram that stands in for one. Both take
  // the same rail rules (a 40px square, the label clipped, the count as a dot), so a label can
  // never wrap letter by letter beside its own initial.
  const hasIcon = $derived(props.icon !== undefined || (collapsed && monogram !== undefined));

  // The tooltip anchors to the rendered link or button by reference, so its panel never sits
  // inside the list item and a count arriving later does not remount the row (which would drop
  // the focus the keyboard user is on).
  let listItem: HTMLLIElement | undefined = $state();
  let anchor: HTMLElement | null = $state(null);
  $effect(() => {
    anchor = listItem?.querySelector<HTMLElement>('[data-cinder-navigation-item]') ?? null;
  });

  // When this item sits inside a SideNavigationGroup, report its active state
  // so the group can light up its trigger. Outside a group the context is
  // undefined and these effects are no-ops.
  let handle: SideNavigationGroupRegistration | undefined;
  // One-time registration: no reactive reads, so it runs exactly once at mount
  // and cleans up once at unmount. Keeping it free of `active` avoids coupling
  // registration to the group's counter writes (which would loop).
  $effect(() => {
    if (!group) return;
    handle = group.register();
    return () => {
      handle?.unregister();
      handle = undefined;
    };
  });
  // Ongoing active reporting. Runs on mount (reporting the initial state) and on
  // every `active` change. `handle` is populated by the registration effect,
  // which Svelte runs first (declaration order) in the same mount flush.
  $effect(() => {
    handle?.setActive(active);
  });
</script>

{#snippet indicator()}
  {#if badgeWord !== undefined}
    <!-- Hidden from assistive technology: the row's name carries the word. A collapsed row hides
         it visually too; its tooltip says it. -->
    <span class="cinder-side-navigation-item__badge" aria-hidden="true">
      <Badge variant="neutral" size="xs">{badgeWord}</Badge>
    </span>
  {:else if props.dot !== undefined}
    <!-- Hidden from assistive technology: the row's name carries the meaning. -->
    <span class="cinder-side-navigation-item__dot" aria-hidden="true">
      <StatusDot status={props.dot} size="sm" labelVisible={false} />
    </span>
  {:else if countValue !== undefined}
    <!-- Plain text, never a badge: the row's name carries the meaning, so the number is a quiet
         figure at the trailing edge. -->
    <span
      class="cinder-side-navigation-item__count"
      role={countWords === undefined ? undefined : 'img'}
      aria-label={countWords === undefined ? undefined : countPhrase}
    >
      {countValue}
    </span>
  {/if}
{/snippet}

{#snippet reason()}
  <span id={reasonId} class="cinder-side-navigation-item__reason">{reasonText}</span>
{/snippet}

{#snippet row()}
  {#if props.icon}
    <span class="cinder-side-navigation-item__icon" aria-hidden="true">
      {@render props.icon()}
    </span>
    {#if reasonText !== undefined}
      <!-- The label and its reason stack beside the icon, so the reason starts where the label's
           text starts. -->
      <span class="cinder-side-navigation-item__text">
        <span class="cinder-side-navigation-item__label">
          {@render props.children()}
        </span>
        {@render reason()}
      </span>
    {:else}
      <span class="cinder-side-navigation-item__label">
        {@render props.children()}
      </span>
    {/if}
    {@render indicator()}
  {:else}
    <!-- Legacy shape, kept for a row that draws its own icon inside `children`: the consumer's
         nodes stay direct children of the link, so a shell that styles the link's children (the
         Interborough rail hides every direct child except an svg or an aria-hidden node when
         collapsed) keeps finding its icon where it always did. -->
    {#if collapsed && monogram !== undefined}
      <!-- A row with no icon would vanish from an icon rail, leaving a blank column. Its initial
           stands in for the icon; the label still names the row and fills its tooltip. -->
      <span class="cinder-side-navigation-item__monogram" aria-hidden="true">{monogram}</span>
      <!-- The label text is clipped, not removed, so it stays in the accessible name and can never
           wrap letter by letter beside its own initial in the rail's 40px column. -->
      <span class="cinder-side-navigation-item__label">
        {@render props.children()}
      </span>
    {:else}
      {@render props.children()}
    {/if}
    {@render indicator()}
    {#if reasonText !== undefined}
      <!-- Last, so it wraps onto its own line under the children, which stay direct children. -->
      {@render reason()}
    {/if}
  {/if}
{/snippet}

<li bind:this={listItem} class={classNames('cinder-side-navigation__item', props.listItemClass)}>
  <NavigationItem
    {...navigationItemProps}
    aria-label={accessibleName}
    aria-describedby={describedBy}
    class={classNames('cinder-side-navigation-item', props.class)}
    data-cinder-reason={reasonText === undefined ? undefined : ''}
    data-cinder-tooltip={tooltipText === undefined ? undefined : ''}
    data-cinder-collapsed={collapsed ? '' : undefined}
    data-cinder-has-icon={hasIcon ? '' : undefined}
    variant="vertical"
  >
    {@render row()}
  </NavigationItem>
  {#if tooltipText !== undefined}
    <Tooltip text={tooltipText} placement="right" describe={false} triggerRef={anchor} />
  {/if}
</li>
