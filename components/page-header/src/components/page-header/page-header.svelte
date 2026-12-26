<script lang="ts" module>
  export type {
    PageHeaderCreateAction,
    PageHeaderHeadingLevel,
    PageHeaderOverflowAction,
    PageHeaderProps,
    PageHeaderStatusPlacement,
    PageHeaderTone,
    PageHeaderVariant,
  } from './page-header.types.ts';
</script>

<script lang="ts">
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import Plus from '@lucide/svelte/icons/plus';

  import { setActionEmphasisContext } from '@lostgradient/foundation/_internal/action-emphasis-context.ts';
  import {
    actionIdentity,
    actionMenuTriggerIdentity,
    followActionFocus,
    keyActions,
  } from '@lostgradient/foundation/_internal/action-focus.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useIntersection } from '@lostgradient/foundation/utilities/use-intersection.svelte.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import CompactActions from '@lostgradient/foundation/_internal/compact-actions.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { Dropdown } from '@lostgradient/dropdown/components/dropdown/index.ts';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import type { PageHeaderOverflowAction, PageHeaderProps } from './page-header.types.ts';
  import './page-header.css';

  const headerId = $props.id();
  const createReasonId = `${headerId}-create-reason`;

  let {
    title,
    titleSoft,
    headingLevel = 1,
    variant = 'default',
    tone = 'plain',
    eyebrow,
    description,
    breadcrumbs,
    actions,
    compactActions = true,
    actionsNote,
    actionsNoteId,
    decisions,
    overflow,
    overflowLabel = 'More actions',
    facts,
    media,
    art,
    focal,
    collapsed = $bindable(false),
    collapsedBar = true,
    createAction,
    error = false,
    inset = false,
    divider = false,
    status,
    statusPlacement = 'below',
    narrowActions = 'own-row',
    narrowTitle = 'visible',
    titleText,
    titleLines,
    class: className,
    ...rest
  }: PageHeaderProps = $props();

  // Clamp to 1–6 so an out-of-range value from an untyped caller (JS, schema-driven usage)
  // never builds <h0>/<hNaN>. Matches Card's heading clamp.
  const resolvedHeadingLevel = $derived(
    Number.isFinite(Math.trunc(Number(headingLevel)))
      ? Math.min(6, Math.max(1, Math.trunc(Number(headingLevel))))
      : 1,
  );
  const titleTag = $derived(`h${resolvedHeadingLevel}` as const);

  // An unknown variant or tone from an untyped caller draws the default header and the plain band.
  const resolvedVariant = $derived(variant === 'large' || variant === 'hero' ? variant : 'default');
  const resolvedTone = $derived(
    tone === 'tint' || tone === 'accent' || tone === 'night' ? tone : 'plain',
  );
  const hero = $derived(resolvedVariant === 'hero');
  const useCompactActions = $derived(compactActions !== false);
  // The accent and night bands are dark whatever the page's theme, so they are dark theme islands:
  // every Cinder token inside resolves to its dark value, and the band redeclares the few a button
  // and a segmented control read (page-header.css).
  const darkBand = $derived(hero && (resolvedTone === 'accent' || resolvedTone === 'night'));

  // A decision is never hidden: an overflow action marked `decision` is drawn as a visible button
  // beside the `decisions` group, and only the rest go in the menu.
  // A key is read against the whole list, so an action keeps it when `decision` moves it across.
  const decisionOverflow = $derived(
    keyActions(
      (overflow ?? []).filter((action) => action.decision === true),
      overflow ?? [],
    ),
  );
  const menuOverflow = $derived(
    keyActions(
      (overflow ?? []).filter((action) => action.decision !== true),
      overflow ?? [],
    ),
  );
  const hasDecisions = $derived(decisions !== undefined || decisionOverflow.length > 0);
  // A large title's sticky bar carries the decisions once the title has scrolled away, so a decision
  // is never out of reach below the fold of the page.
  const barCarriesDecisions = $derived(resolvedVariant === 'large' && collapsedBar && hasDecisions);
  let header: HTMLDivElement | undefined;
  followActionFocus({
    scope: headerId,
    track: () => {
      void barCarriesDecisions;
      for (const { key, href, decision } of overflow ?? []) void [key, href, decision];
    },
    owner: () => header,
    inMenu: (identity) =>
      menuOverflow.some(({ eachKey }) => actionIdentity(headerId, eachKey, 'menu-') === identity),
  });
  // Every action but the create "+": in a narrow header these drop to a row of their own under
  // the title, and the "+" stays beside it.
  const hasOtherActions = $derived(
    hasDecisions || actions !== undefined || menuOverflow.length > 0,
  );
  const hasActions = $derived(hasOtherActions || createAction !== undefined);
  const hideActionsWhenNarrow = $derived(narrowActions === 'hidden' && actions !== undefined);
  // Nothing else in the actions' box, so a narrow header drops the box, its row and its gap.
  const actionsAlone = $derived(
    hideActionsWhenNarrow && !hasDecisions && menuOverflow.length === 0,
  );
  // A hero draws the create "+" in the same box.
  const boxHidesWhenNarrow = $derived(actionsAlone && (!hero || createAction === undefined));
  // The caption under the actions is drawn only with actions to explain, and describes their group.
  const hasActionsNote = $derived(hasActions && actionsNote !== undefined && actionsNote !== '');
  const resolvedActionsNoteId = $derived(actionsNoteId ?? `${headerId}-actions-note`);

  // A title clamped with `titleLines` ends in an ellipsis. Only a title that is actually cut
  // off gets the Cinder tooltip with all of it, and a stop of its own so the keyboard reaches it:
  // a native `title` attribute is neither, and would repeat every short title on hover.
  const fullTitle = $derived(typeof title === 'string' ? `${title}${titleSoft ?? ''}` : titleText);
  let titleElement = $state<HTMLElement | null>(null);
  let titleCutOff = $state(false);
  // A clamp hides whole lines, so a line is hidden when its middle is under the box. The scroll
  // height cannot say: a face taller than its line spills past the box with every word shown. Its
  // middle stays the line's, since the half-leading is the same above and below.
  function hidesALine(element: HTMLElement): boolean {
    const { bottom } = element.getBoundingClientRect();
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    return Array.from(range.getClientRects()).some((line) => (line.top + line.bottom) / 2 > bottom);
  }
  function measureTitle(): void {
    // A two-line title is cut off in height; a one-line title (`titleLines={1}`) in width.
    titleCutOff =
      titleElement !== null &&
      (hidesALine(titleElement) || titleElement.scrollWidth - titleElement.clientWidth > 1);
  }
  const observeTitle = useResizeObserver(measureTitle);
  $effect(() => {
    // The words can change without the box changing size.
    void fullTitle;
    void title;
    measureTitle();
  });

  // A large title has collapsed once it is out of view above the middle of the viewport: scrolled
  // away upward, not waiting below the fold. Measured against the viewport, so it also holds when
  // the page scrolls inside a region of its own.
  function trackTitle(entry: IntersectionObserverEntry): void {
    const middle = entry.rootBounds ? entry.rootBounds.top + entry.rootBounds.height / 2 : 0;
    collapsed = !entry.isIntersecting && entry.boundingClientRect.top < middle;
  }
  const titleIntersection = useIntersection(trackTitle, {
    enabled: () => resolvedVariant === 'large',
  });

  // An unknown variant from an untyped caller draws the primary the create action is by default.
  const createVariant = $derived(createAction?.variant === 'secondary' ? 'secondary' : 'primary');

  // While a full-page error shows under the header its primary buttons draw as secondary.
  setActionEmphasisContext({
    get demotePrimary() {
      return error;
    },
  });
</script>

{#snippet statusLine(placement: 'inline' | 'below')}
  {#if status}
    <div class="cinder-page-header__status" data-cinder-placement={placement}>
      {@render status()}
    </div>
  {/if}
{/snippet}

{#snippet softTitle()}{#if titleSoft}<span class="cinder-page-header__title-soft">{titleSoft}</span
    >{/if}{/snippet}

{#snippet titleWords()}
  {#if typeof title === 'string'}
    {title}{@render softTitle()}
  {:else}
    {@render title()}{@render softTitle()}
  {/if}
{/snippet}

{#snippet headingBody()}
  <div class="cinder-page-header__title-line">
    <svelte:element
      this={titleTag}
      bind:this={titleElement}
      class="cinder-page-header__title"
      tabindex={titleCutOff && fullTitle ? 0 : undefined}
      {@attach observeTitle}
      {@attach titleIntersection}
    >
      {@render titleWords()}
    </svelte:element>
    {#if titleCutOff && fullTitle}
      <Tooltip text={fullTitle} describe={false} triggerRef={titleElement} />
    {/if}
    {#if statusPlacement === 'inline'}
      {@render statusLine('inline')}
    {/if}
  </div>
  {#if statusPlacement !== 'inline'}
    {@render statusLine('below')}
  {/if}
  {#if description}
    <p class="cinder-page-header__description">
      {#if typeof description === 'string'}
        {description}
      {:else}
        {@render description()}
      {/if}
    </p>
  {/if}
{/snippet}

{#snippet createIcon()}
  {#if createAction?.icon}
    {@render createAction.icon()}
  {:else}
    <Plus class="cinder-icon-sm" aria-hidden="true" />
  {/if}
{/snippet}

{#snippet createActionButton()}
  {#if createAction}
    {#if createAction.inertReason}
      <span id={createReasonId} class="cinder-sr-only">{createAction.inertReason}</span>
    {/if}
    <!-- A "+" alone, primary unless the page's one primary is elsewhere (`variant`): the label is
         the button's name for assistive technology and its hover title, never drawn (owner,
         2026-12-15, replacing the labelled button of 2026-11-19). Under a full-page error it draws
         as secondary, so Try again is the one primary. -->
    {#if createAction.href !== undefined}
      <Button
        variant={createVariant}
        href={createAction.href}
        aria-disabled={createAction.inertReason ? 'true' : undefined}
        aria-describedby={createAction.inertReason ? createReasonId : undefined}
        mutating={createAction.mutating ?? true}
        onclick={createAction.onclick}
        class="cinder-page-header__create"
        iconOnly
        label={createAction.label}
        title={createAction.label}
        leadingIcon={createIcon}
      />
    {:else}
      <Button
        variant={createVariant}
        aria-disabled={createAction.inertReason ? 'true' : undefined}
        aria-describedby={createAction.inertReason ? createReasonId : undefined}
        disabled={createAction.disabled}
        mutating={createAction.mutating ?? true}
        onclick={createAction.onclick}
        class="cinder-page-header__create"
        iconOnly
        label={createAction.label}
        title={createAction.label}
        leadingIcon={createIcon}
      />
    {/if}
  {/if}
{/snippet}

{#snippet actionsCaption()}
  {#if hasActionsNote}
    <p
      id={resolvedActionsNoteId}
      class="cinder-page-header__actions-note"
      data-cinder-wide-only={boxHidesWhenNarrow ? '' : undefined}
    >
      {#if typeof actionsNote === 'string'}
        {actionsNote}
      {:else if actionsNote}
        {@render actionsNote()}
      {/if}
    </p>
  {/if}
{/snippet}

{#snippet decisionButton(action: PageHeaderOverflowAction, identity: string)}
  {#if action.href !== undefined}
    <Button
      variant={action.danger ? 'danger' : 'secondary'}
      href={action.href}
      data-cinder-action={identity}
      aria-disabled={action.disabled ? 'true' : undefined}
      onclick={action.onclick}
    >
      {action.label}
    </Button>
  {:else}
    <Button
      variant={action.danger ? 'danger' : 'secondary'}
      data-cinder-action={identity}
      aria-disabled={action.disabled ? 'true' : undefined}
      onclick={action.onclick}
    >
      {action.label}
    </Button>
  {/if}
{/snippet}

{#snippet decisionGroup(extraClass: string | undefined, inertGroup: boolean)}
  <div
    class={classNames('cinder-page-header__decisions', extraClass)}
    inert={inertGroup ? true : undefined}
  >
    {#if decisions}{@render decisions()}{/if}
    {#each decisionOverflow as { action, eachKey } (eachKey)}
      {@render decisionButton(action, actionIdentity(headerId, eachKey, 'decision-'))}
    {/each}
  </div>
{/snippet}

{#snippet actionGroups()}
  {#if hasDecisions}
    <!-- Once the large title has scrolled away the sticky bar carries the decisions, so this group
         is out of view and out of the tab order until the header is back. -->
    {@render decisionGroup(undefined, barCarriesDecisions && collapsed)}
  {/if}
  {#if hideActionsWhenNarrow}
    <!-- A box of its own that draws nothing, for the stylesheet to take out of a narrow header. -->
    <div class="cinder-page-header__wide-actions">{@render actions?.()}</div>
  {:else if actions}
    {@render actions()}
  {/if}
  {#if menuOverflow.length > 0}
    <Dropdown id={`${headerId}-overflow`} placement="bottom-end">
      <Dropdown.Trigger
        class="cinder-page-header__overflow"
        caretVisible={false}
        aria-label={overflowLabel}
        data-cinder-action={actionMenuTriggerIdentity(headerId)}
      >
        <Ellipsis class="cinder-icon-sm" aria-hidden="true" />
      </Dropdown.Trigger>
      <Dropdown.Menu>
        {#each menuOverflow as { action, eachKey } (eachKey)}
          <Dropdown.Item
            {...action.href !== undefined ? { href: action.href } : {}}
            data-cinder-action={actionIdentity(headerId, eachKey, 'menu-')}
            variant={action.danger ? 'danger' : 'default'}
            disabled={action.disabled}
            onclick={action.onclick}
          >
            {action.label}
          </Dropdown.Item>
        {/each}
      </Dropdown.Menu>
    </Dropdown>
  {/if}
{/snippet}

{#if resolvedVariant === 'large' && collapsedBar}
  <!-- The title again, at the default size, in a sticky bar once the large title scrolls away, with
       the decision actions at its end. It sits before the header, in the page's flow, so it stays
       stuck for the whole page; the heading itself stays where it is, so the title is hidden from
       assistive technology. The decisions are live only while the bar is showing. -->
  <div
    class="cinder-page-header__bar"
    data-cinder-collapsed={collapsed ? '' : undefined}
    aria-hidden={barCarriesDecisions ? undefined : 'true'}
  >
    <div class="cinder-page-header__bar-surface">
      <span class="cinder-page-header__bar-title" aria-hidden="true">{@render titleWords()}</span>
      {#if barCarriesDecisions}
        {@render decisionGroup('cinder-page-header__bar-decisions', !collapsed)}
      {/if}
    </div>
  </div>
{/if}

<div
  bind:this={header}
  class={classNames('cinder-page-header', className)}
  data-cinder-inset={inset ? 'true' : undefined}
  data-cinder-divider={divider ? 'true' : undefined}
  data-cinder-regular-actions={!useCompactActions && !hero ? '' : undefined}
  data-cinder-narrow-actions={narrowActions === 'beside-status' || narrowActions === 'hidden'
    ? narrowActions
    : undefined}
  data-cinder-title-lines={titleLines === 1 ? '1' : titleLines === 2 ? '2' : undefined}
  data-cinder-narrow-title={narrowTitle === 'visually-hidden' ? 'visually-hidden' : undefined}
  data-cinder-variant={resolvedVariant === 'default' ? undefined : resolvedVariant}
  data-cinder-tone={hero ? resolvedTone : undefined}
  data-theme={darkBand ? 'dark' : undefined}
  {...rest}
>
  {#if hero}
    <div class="cinder-page-header__decor" aria-hidden="true">
      <div class="cinder-page-header__pattern"></div>
      {#if art && !focal}
        <div class="cinder-page-header__art">{@render art()}</div>
      {/if}
    </div>
    <div class="cinder-page-header__hero">
      <div class="cinder-page-header__hero-copy">
        {#if breadcrumbs}
          <div class="cinder-page-header__breadcrumbs">
            {@render breadcrumbs()}
          </div>
        {/if}
        {#if eyebrow}
          <p class="cinder-page-header__eyebrow">{eyebrow}</p>
        {/if}
        {@render headingBody()}
        {#if facts}
          <div class="cinder-page-header__facts">{@render facts()}</div>
        {/if}
        {#if hasActions}
          <div
            class="cinder-page-header__hero-actions"
            data-cinder-wide-only={boxHidesWhenNarrow ? '' : undefined}
            role={hasActionsNote ? 'group' : undefined}
            aria-describedby={hasActionsNote ? resolvedActionsNoteId : undefined}
          >
            {@render actionGroups()}{@render createActionButton()}
          </div>
          {@render actionsCaption()}
        {/if}
      </div>
      {#if focal}
        <div class="cinder-page-header__focal">{@render focal()}</div>
      {:else if media}
        <div class="cinder-page-header__media">{@render media()}</div>
      {/if}
    </div>
  {:else}
    {#if breadcrumbs}
      <div class="cinder-page-header__breadcrumbs">
        {@render breadcrumbs()}
      </div>
    {/if}

    <div class="cinder-page-header__row">
      <div class="cinder-page-header__heading-group">
        {@render headingBody()}
      </div>

      {#if hasOtherActions}
        <div
          class="cinder-page-header__actions"
          data-cinder-wide-only={boxHidesWhenNarrow ? '' : undefined}
          role={hasActionsNote ? 'group' : undefined}
          aria-describedby={hasActionsNote ? resolvedActionsNoteId : undefined}
        >
          <CompactActions compact={useCompactActions}>
            {@render actionGroups()}
          </CompactActions>
        </div>
      {/if}
      {#if createAction}
        <div class="cinder-page-header__actions cinder-page-header__create-slot">
          <CompactActions compact={useCompactActions}>
            {@render createActionButton()}
          </CompactActions>
        </div>
      {/if}
      {@render actionsCaption()}
    </div>
  {/if}
</div>
