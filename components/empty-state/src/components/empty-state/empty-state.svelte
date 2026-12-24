<script lang="ts" module>
  export type { EmptyStateAction, EmptyStateKind, EmptyStateProps } from './empty-state.types.ts';
</script>

<script lang="ts">
  import type { EmptyStateProps } from './empty-state.types.ts';
  import Check from '@lucide/svelte/icons/check';
  import Funnel from '@lucide/svelte/icons/funnel';
  import Plug from '@lucide/svelte/icons/plug';
  import Search from '@lucide/svelte/icons/search';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';

  import Button from '@lostgradient/button/components/button/button.svelte';
  import { phoneViewport } from '@lostgradient/foundation/_internal/phone-viewport.svelte.ts';
  import {
    actionIdentity,
    followActionFocus,
    keyActions,
  } from '@lostgradient/foundation/_internal/action-focus.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './empty-state.css';

  // One centred layout wherever the state sits (owner, 2026-11-19 and 2026-12-14): there is no
  // size, alignment, border or row prop to pick, so a page, a tab and a panel all draw the same state.
  let {
    title,
    description,
    class: className,
    headingLevel = 3,
    placement = 'content',
    kind = 'first-use',
    onClearFilters,
    clearFiltersLabel = 'Clear filters',
    icon,
    illustration,
    action,
    actions = [],
    actionsLabel,
    children,
    ...rest
  }: EmptyStateProps = $props();

  // SSR-safe, per-instance id so the container can name itself from its title,
  // giving the heading a programmatic relationship to the region it labels.
  const titleId = $props.id();
  /** The id of an inert action's reason, which describes its button. */
  const reasonId = (index: number): string => `${titleId}-action-${String(index)}-reason`;
  const keyedActions = $derived(keyActions(actions));
  let root: HTMLDivElement | undefined;

  followActionFocus({
    scope: titleId,
    track: () => {
      for (const { key, href } of actions) void [key, href];
    },
    owner: () => root,
  });

  // Coerce + clamp at runtime: a consumer can pass 0, 7, NaN, or a non-numeric
  // value despite the TS literal union, and <h0>/<hNaN> is invalid markup.
  const safeLevel = $derived(
    Number.isFinite(Math.trunc(Number(headingLevel)))
      ? Math.min(6, Math.max(1, Math.trunc(Number(headingLevel))))
      : 3,
  );
  const tag = $derived(`h${safeLevel}`);

  // Normalise at runtime: an unknown kind behaves as the default rather than producing a root
  // attribute no stylesheet rule matches.
  const safeKind = $derived(
    kind === 'filtered' ||
      kind === 'done' ||
      kind === 'blocked' ||
      kind === 'not-found' ||
      kind === 'disabled'
      ? kind
      : 'first-use',
  );
  const safePlacement = $derived(placement === 'page' ? 'page' : 'content');
  const showClearFilters = $derived(safeKind === 'filtered' && onClearFilters !== undefined);
  const showAction = $derived(action !== undefined || actions.length > 0);
  // A blocked state names a problem that stops the person's work; without a button it is a dead
  // end, however well the sentence says what to do.
  $effect(() => {
    if (safeKind === 'blocked' && !showAction) {
      devWarn(
        '[cinder/EmptyState] a `blocked` state has no action. It names something that stops the work, so give it the button that clears the block (`actions` or `action`).',
      );
    }
  });
  // First use shows the view's own icon, so it has no default glyph; every other kind is a state
  // with a glyph of its own, used when the consumer does not pass one. An illustration is a larger
  // picture that stands in for the disc.
  const hasDisc = $derived(
    illustration === undefined && (icon !== undefined || safeKind !== 'first-use'),
  );
</script>

<div
  bind:this={root}
  {...rest}
  class={classNames('cinder-empty-state', className)}
  role="group"
  data-cinder-kind={safeKind}
  data-cinder-placement={safePlacement}
  data-cinder-phone={phoneViewport.current ? '' : undefined}
  aria-labelledby={titleId}
>
  {#if illustration}
    <div class="cinder-empty-state-illustration" aria-hidden="true">
      {@render illustration()}
    </div>
  {/if}
  {#if hasDisc}
    <div class="cinder-empty-state-icon" aria-hidden="true">
      {#if icon}
        {@render icon()}
      {:else if safeKind === 'done'}
        <Check />
      {:else if safeKind === 'filtered'}
        <Funnel />
      {:else if safeKind === 'not-found'}
        <Search />
      {:else if safeKind === 'disabled'}
        <Plug />
      {:else}
        <TriangleAlert />
      {/if}
    </div>
  {/if}
  <svelte:element this={tag} id={titleId} class="cinder-empty-state-title">
    {title}
  </svelte:element>
  {#if description}
    <p class="cinder-empty-state-description">{description}</p>
  {/if}
  {#if showClearFilters || showAction}
    <div
      class="cinder-empty-state-action"
      role={actionsLabel === undefined ? undefined : 'group'}
      aria-label={actionsLabel}
    >
      {#if showClearFilters}
        <Button variant="secondary" label={clearFiltersLabel} onclick={() => onClearFilters?.()} />
      {/if}
      {#each keyedActions as { action: item, eachKey }, index (eachKey)}
        {const variant = $derived(item.variant ?? (index === 0 ? 'primary' : 'secondary'))}
        {const describedBy = $derived(item.inertReason ? reasonId(index) : undefined)}
        {#if item.inertReason}
          <span id={reasonId(index)} class="cinder-sr-only">{item.inertReason}</span>
        {/if}
        {const icon = $derived(item.icon === undefined ? {} : { leadingIcon: item.icon })}
        {#if item.href !== undefined}
          <Button
            {...icon}
            {variant}
            href={item.href}
            data-cinder-action={actionIdentity(titleId, eachKey)}
            target={item.external ? '_blank' : undefined}
            rel={item.external ? 'noopener noreferrer' : undefined}
            onclick={item.onclick}
            mutating={item.mutating ?? false}
            aria-disabled={item.inertReason ? 'true' : undefined}
            aria-describedby={describedBy}
          >
            {item.label}{#if item.external}<span class="cinder-sr-only"
                >{` ${item.newTabLabel ?? '(opens in a new tab)'}`}</span
              >{/if}
          </Button>
        {:else}
          <Button
            {...icon}
            {variant}
            data-cinder-action={actionIdentity(titleId, eachKey)}
            onclick={item.onclick}
            mutating={item.mutating ?? false}
            aria-disabled={item.inertReason ? 'true' : undefined}
            aria-describedby={describedBy}
          >
            {item.label}
          </Button>
        {/if}
      {/each}
      {#if action}
        {@render action()}
      {/if}
    </div>
  {/if}
  {#if children}
    <div class="cinder-empty-state-details">
      {@render children()}
    </div>
  {/if}
</div>
