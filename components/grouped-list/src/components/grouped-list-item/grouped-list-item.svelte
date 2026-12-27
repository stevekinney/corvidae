<script lang="ts" module>
  export type {
    GroupedListItemAction,
    GroupedListItemLeadingKind,
    GroupedListItemLines,
    GroupedListItemProps,
    GroupedListItemUrgency,
  } from './grouped-list-item.types.ts';
</script>

<script lang="ts">
  import { getContext, tick } from 'svelte';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Clock from '@lucide/svelte/icons/clock';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import type { GroupedListItemAction, GroupedListItemProps } from './grouped-list-item.types.ts';
  import {
    GROUPED_LIST_CONTEXT,
    type GroupedListContext,
  } from '../grouped-list/grouped-list-context.ts';
  import './grouped-list-item.css';

  let {
    title,
    subtitle,
    leading,
    leadingKind = 'icon',
    lead,
    timeWindow,
    timeCaption,
    urgency,
    staleAge,
    staleLabel,
    photo,
    trailing,
    action,
    actions,
    actionsTogether = false,
    chevron,
    chevronColumn = false,
    titleLines,
    subtitleLines,
    tooltip,
    subtitleTooltip,
    arriving = false,
    selected = false,
    suggested = false,
    suggestedLabel = 'Suggested',
    href,
    target,
    rel,
    class: className,
    ...rest
  }: GroupedListItemProps = $props();

  const showChevron = $derived(chevron ?? href !== undefined);

  // One native tooltip on the row, never one per line: on a linked row the link's cover lies over
  // every line, so a tooltip on the subtitle could never be reached. The title, a line break, then
  // the subtitle's text; whichever is set, alone, when only one is.
  const rowTooltip = $derived(
    [tooltip, subtitleTooltip].filter((part) => part !== undefined && part !== '').join('\n') ||
      undefined,
  );

  // A `lead` snippet wins; otherwise a time window makes the row time-led.
  const timed = $derived(!lead && timeWindow !== undefined);
  const list = getContext<GroupedListContext | undefined>(GROUPED_LIST_CONTEXT);
  const leadBesideContent = $derived(timed && list?.widestTimeColumn === true);
  // The window up to and with its first dash, then the rest.
  const windowParts = $derived(
    /^(.*?[-–—])(.+)$/su.exec(timeWindow ?? '')?.slice(1) ?? [timeWindow],
  );

  const generatedId = $props.id();
  const hasActions = $derived(actions !== undefined && actions.length > 0);

  /** Blocks a disabled action's click, as `aria-disabled` alone does not. */
  function guardDisabled(item: GroupedListItemAction) {
    return (event: MouseEvent) => {
      if (item.disabled) {
        event.preventDefault();
        return;
      }
      item.onclick?.(event);
    };
  }

  // `_blank` links always carry noopener and noreferrer, merged into the consumer's tokens.
  const resolvedRel = $derived.by(() => {
    if (target?.toLowerCase() !== '_blank') return rel;
    const tokens = new Set((rel ?? '').split(/\s+/).filter(Boolean));
    tokens.add('noopener');
    tokens.add('noreferrer');
    return [...tokens].join(' ');
  });

  let row: HTMLLIElement | undefined;
  // `$state` because the element comes and goes with the actions.
  let actionsElement = $state<HTMLDivElement>();

  /**
   * A moved or removed button leaves focus on the page. A moved one takes it back; for a removed
   * one the row it was in takes it instead. Focus that has since gone elsewhere stays there.
   */
  function keepFocusInRow(button: Element): void {
    if (!row?.isConnected) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    if (button.isConnected) {
      if (button instanceof HTMLElement) button.focus({ preventScroll: true });
      return;
    }
    const owner = row;
    if (!owner.hasAttribute('tabindex')) {
      owner.tabIndex = -1;
      owner.addEventListener('blur', () => owner.removeAttribute('tabindex'), { once: true });
    }
    owner.focus();
  }

  // Read which button holds focus before the list of buttons is patched: afterwards, a removed
  // button has already lost it.
  $effect.pre(() => {
    for (const item of actions ?? []) void [item.key, item.href];
    const focused = document.activeElement;
    if (focused === null || !actionsElement?.contains(focused)) return;
    void tick().then(() => keepFocusInRow(focused));
  });
</script>

{#snippet textColumn()}
  <div class="cinder-grouped-list-item__text">
    {#if suggested}
      <span class="cinder-grouped-list-item__suggested">{suggestedLabel}</span>
    {/if}
    <div class="cinder-grouped-list-item__title" data-cinder-lines={titleLines}>
      {#if href !== undefined}
        <a
          class="cinder-grouped-list-item__link"
          {href}
          {target}
          rel={resolvedRel}
          aria-current={selected ? 'true' : undefined}>{@render title()}</a
        >
      {:else}
        {@render title()}
      {/if}
    </div>
    {#if subtitle}
      <div class="cinder-grouped-list-item__subtitle" data-cinder-lines={subtitleLines}>
        {@render subtitle()}
      </div>
    {/if}
  </div>
{/snippet}

<!-- In a `widest` column a window may wrap after its dash and nowhere else. The two halves touch in
     the markup, so copied and spoken text are the window as it was given. -->
{#snippet timedLead()}
  <div
    class="cinder-grouped-list-item__lead cinder-grouped-list-item__lead--timed"
    data-cinder-urgency={urgency}
  >
    <span class="cinder-grouped-list-item__lead-window">
      {#if leadBesideContent}
        {#each windowParts as part, index (index)}{#if index > 0}<wbr />{/if}<span
            class="cinder-grouped-list-item__lead-window-part">{part}</span
          >{/each}
      {:else}
        {timeWindow}
      {/if}
    </span>
    {#if timeCaption}
      <span class="cinder-grouped-list-item__lead-caption">{timeCaption}</span>
    {/if}
  </div>
{/snippet}

<!-- The stale marker and the trailing value. -->
{#snippet meta()}
  {#if staleAge}
    <span class="cinder-grouped-list-item__stale" title={staleLabel || `Stale for ${staleAge}`}>
      <Clock size={12} aria-hidden="true" />
      {#if staleLabel}
        <span class="cinder-sr-only">{staleLabel}</span><span aria-hidden="true">{staleAge}</span>
      {:else}
        <span class="cinder-sr-only">Stale, </span>{staleAge}
      {/if}
    </span>
  {/if}
  {#if trailing}
    <div class="cinder-grouped-list-item__trailing">{@render trailing()}</div>
  {/if}
{/snippet}

<li
  bind:this={row}
  {...rest}
  class={classNames(
    'cinder-grouped-list-item',
    href !== undefined && 'cinder-grouped-list-item--linked',
    selected && 'cinder-grouped-list-item--selected',
    timed && 'cinder-grouped-list-item--timed',
    hasActions && 'cinder-grouped-list-item--actions',
    showChevron && 'cinder-grouped-list-item--chevron',
    !showChevron && chevronColumn && 'cinder-grouped-list-item--chevron-column',
    arriving && 'cinder-grouped-list-item--arriving',
    className,
  )}
  title={rowTooltip}
  data-cinder-selected={selected ? '' : undefined}
  data-cinder-suggested={suggested ? '' : undefined}
  aria-current={selected && href === undefined ? 'true' : undefined}
>
  {#if leading}
    <div class="cinder-grouped-list-item__leading" data-cinder-leading={leadingKind}>
      {@render leading()}
    </div>
  {/if}
  {#if leadBesideContent}{@render timedLead()}{/if}
  <div class="cinder-grouped-list-item__content">
    {#if lead}
      <div class="cinder-grouped-list-item__lead">{@render lead()}</div>
    {:else if timed}
      {#if !leadBesideContent}{@render timedLead()}{/if}
    {/if}
    <!-- A time-led row groups its name with what shares the name's line, so a phone can move the
         stale age and the trailing value under a name they would squeeze. Both wrappers are
         `display: contents` in a wide row. -->
    {#if timed}
      <div class="cinder-grouped-list-item__heading">
        {@render textColumn()}
        {#if staleAge || trailing}
          <div class="cinder-grouped-list-item__meta">{@render meta()}</div>
        {/if}
      </div>
    {:else}
      {@render textColumn()}
      {@render meta()}
    {/if}
    <!-- The photo sits at the end of the row, after the trailing value: a row with a photo and one
         without keep everything else in the same place. -->
    {#if photo}
      <div class="cinder-grouped-list-item__photo">{@render photo()}</div>
    {/if}
    {#if showChevron}
      <span class="cinder-grouped-list-item__chevron" aria-hidden="true">
        <ChevronRight size={16} />
      </span>
    {/if}
    {#if action}
      <div class="cinder-grouped-list-item__action">{@render action()}</div>
    {/if}
    {#if hasActions && actions}
      <div
        bind:this={actionsElement}
        class={classNames(
          'cinder-grouped-list-item__actions',
          actionsTogether && 'cinder-grouped-list-item__actions--together',
        )}
      >
        <!-- A key is a string and a position a number, so the two can never be the same key. -->
        {#each actions as item, index (item.key ?? index)}
          {const reasonId = $derived(`${generatedId}-action-${index}-reason`)}
          {const icon = $derived(item.icon === undefined ? {} : { leadingIcon: item.icon })}
          {#if item.href !== undefined}
            <Button
              variant={item.variant ?? 'secondary'}
              size="sm"
              {...icon}
              href={item.href}
              aria-label={item.accessibleName}
              data-changes={item.changes ? '' : undefined}
              aria-disabled={item.disabled ? 'true' : undefined}
              aria-describedby={item.disabled && item.disabledReason ? reasonId : undefined}
              title={item.disabled ? item.disabledReason : undefined}
              onclick={guardDisabled(item)}
            >
              {item.label}
            </Button>
          {:else}
            <Button
              variant={item.variant ?? 'secondary'}
              size="sm"
              {...icon}
              aria-label={item.accessibleName}
              data-changes={item.changes ? '' : undefined}
              aria-disabled={item.disabled ? 'true' : undefined}
              aria-describedby={item.disabled && item.disabledReason ? reasonId : undefined}
              title={item.disabled ? item.disabledReason : undefined}
              onclick={guardDisabled(item)}
            >
              {item.label}
            </Button>
          {/if}
          {#if item.disabled && item.disabledReason}
            <span id={reasonId} class="cinder-sr-only">{item.disabledReason}</span>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
</li>
