<script lang="ts" module>
  export type {
    StackedListItemAction,
    StackedListItemDensity,
    StackedListItemGroupLayout,
    StackedListItemLeadingTone,
    StackedListItemPhoneWidth,
    StackedListItemProps,
    StackedListItemStatusPlacement,
    StackedListItemTitleLines,
    StackedListItemTone,
  } from './stacked-list-item.types.ts';

  // Attributes stripped from forwarded `rest` to keep the <li> non-interactive.
  // Module-scoped so the Set is allocated once, not per component instance.
  const BLOCKED_ATTRS = new Set(['role', 'tabindex']);

  /** The row width below which a row takes its phone form; the stylesheet's container query is 639.98px. */
  const PHONE_ROW_WIDTH = 640;
</script>

<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { getDataListContext } from '../../_internal/data-list-context.ts';
  import { phoneViewport } from '@lostgradient/foundation/_internal/phone-viewport.svelte.ts';
  import {
    hydratedExpandedAttribute,
    hydratedHiddenAttribute,
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
  import type { StackedListItemProps } from './stacked-list-item.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { Dropdown } from '@lostgradient/dropdown/components/dropdown/index.ts';
  import { exposeCutTitle } from '@lostgradient/foundation/_internal/cut-text.svelte.ts';
  import {
    actionIdentity,
    actionMenuTriggerIdentity,
    followActionFocus,
    keyActions,
  } from '@lostgradient/foundation/_internal/action-focus.svelte.ts';
  import './stacked-list-item.css';

  let {
    density,
    class: className,
    leading,
    leadingTone,
    lines,
    selected = false,
    status,
    statusColumn,
    statusPlacement = 'leading',
    phoneWidth = 'row',
    title,
    badge,
    titleLines = 2,
    tooltip,
    time,
    description,
    meta,
    metaCompact,
    metaTooltip,
    wrapMeta = false,
    metaLines = 2,
    detail,
    error,
    onRetry,
    retryLabel = 'Try again',
    trailing,
    trailingGlyph = false,
    actions,
    actionsLabel = 'More actions',
    phoneActions = 'menu',
    details,
    groupLayout = 'row',
    tone = 'neutral',
    expanded = $bindable(false),
    onExpandedChange,
    expandLabel = 'Show',
    collapseLabel = 'Hide',
    href,
    target,
    rel,
    hreflang,
    ...rest
  }: StackedListItemProps = $props();

  function setExpanded(nextExpanded: boolean): void {
    expanded = nextExpanded;
    onExpandedChange?.(nextExpanded);
  }

  const disclosure = nativeDisclosure({
    open: () => expanded,
    onBrowserToggle: setExpanded,
  });

  let disclosureSummary = $state<HTMLElement>();
  let detailsRegion = $state<HTMLElement>();

  // A `<details>` opened before this script ran says so only once it is read. Until then `expanded`
  // may be stale: writing `hidden` from it would collapse what is on screen and move the page.
  let stateRead = $state(false);
  function readDisclosure(element: HTMLDetailsElement) {
    const release = disclosure(element);
    stateRead = true;
    return release;
  }

  // Closing hides the details, and focus inside them would fall to the document.
  $effect.pre(() => {
    if (stateRead && !expanded && detailsRegion?.contains(document.activeElement)) {
      disclosureSummary?.focus();
    }
  });

  /**
   * Hydrated, the state drives the `<details>`, so the browser's own toggle never runs. A link or
   * control a caller draws inside the summary keeps its own click.
   */
  function handleSummaryClick(event: MouseEvent): void {
    const { target: clicked, currentTarget: summary } = event;
    if (clicked instanceof Element && summary instanceof Element) {
      const control = clicked.closest('a, button, input, select, textarea, label');
      if (control !== null && summary.contains(control)) return;
    }
    event.preventDefault();
    setExpanded(!expanded);
  }

  // Density resolution: an explicit per-row `density` prop wins; otherwise the
  // enclosing DataList's list-level density (if any) applies; otherwise the
  // row's own default of `comfortable`. A standalone StackedListItem (no
  // DataList ancestor) reads `undefined` from the context and uses the default.
  // Context identity is stable: `getDataListContext()` reads the Svelte context
  // once at component instantiation. Reactivity is preserved because the
  // returned object uses a getter (`get density() { return density }`) rather
  // than a snapshot value — reading `dataListContext?.density` inside `$derived`
  // re-subscribes to that getter every time DataList's `density` prop changes.
  // Avoid destructuring the context object; doing so captures the value at
  // read time and breaks reactivity.
  //
  // Limitation: if a StackedListItem row is dynamically moved between DataList
  // instances after mount, the context read is not retried and the new parent's
  // density is not inherited. Mount rows inside the intended DataList only.
  const dataListContext = getDataListContext();
  const resolvedDensity = $derived(density ?? dataListContext?.density ?? 'comfortable');

  const generatedId = $props.id();

  // A row is in the status-first "lines" layout when it has a status (or keeps the column for one),
  // a time, or details; otherwise it keeps the original body stack.
  const reservesStatusColumn = $derived(
    status !== undefined || (statusColumn ?? dataListContext?.statusColumn ?? false),
  );
  // A band group row is one line of its own and takes none of the two-line layout.
  const isBand = $derived(details !== undefined && groupLayout === 'band');
  const isLines = $derived(
    !isBand &&
      (reservesStatusColumn ||
        time !== undefined ||
        details !== undefined ||
        lines === true ||
        error !== undefined),
  );
  // A group row is not a link: its only control is the disclosure button. A row that failed to
  // load is not a link either: its details are the thing that is missing.
  const linkHref = $derived(details === undefined && error === undefined ? href : undefined);
  // A linked row's title link covers every line, so a tooltip on line two could never be reached
  // (COR-2227): the linked row draws one tooltip on the row itself, the title, a line break, then
  // line two, and none on its lines. An unlinked row keeps one tooltip per line.
  const rowTooltip = $derived(
    linkHref === undefined
      ? undefined
      : [tooltip, metaTooltip].filter((part) => part !== undefined && part !== '').join('\n') ||
          undefined,
  );
  // A time given as text is drawn as its parts, each kept whole: the day with its comma, then the
  // clock after the last comma ("Yesterday," and "6:00 PM"; "Mon, Nov 2," and "3:00 AM"). Where
  // the row lets its time wrap, it breaks only there.
  const timeParts = $derived.by(() => {
    if (typeof time !== 'string') return undefined;
    const comma = time.lastIndexOf(', ');
    return comma < 0 ? [time] : [time.slice(0, comma + 1), time.slice(comma + 2)];
  });
  const lineTooltip = $derived(linkHref === undefined ? tooltip : undefined);
  const lineMetaTooltip = $derived(linkHref === undefined ? metaTooltip : undefined);
  // The phone form is the row's own width below 640px, not the viewport's (COR-2448), so a row in
  // a 360px pane of a wide window takes it and a row in a wide column of a narrow window does not.
  // The stylesheet asks the same question with a container query; the script needs the answer for
  // the actions (one menu button, or buttons), which CSS cannot swap. Until the row has a
  // measurable width (the server, a test with no layout), the viewport stands in.
  let rowWidth = $state<number | undefined>(undefined);
  const measureRow = useResizeObserver((entries) => {
    // A callback with no entries (an empty list, or none passed, as a test double may) changes
    // nothing: the last measured width stands.
    const entry = (entries as ResizeObserverEntry[] | undefined)?.at(-1);
    if (entry) rowWidth = entry.contentRect.width;
  });
  // A row asked to follow the window (`phoneWidth="viewport"`) takes the phone form from the
  // viewport alone, and the stylesheet's container queries pass it by (`data-cinder-phone-width`).
  const viewportWidth = $derived(phoneWidth === 'viewport');
  const phone = $derived(
    viewportWidth
      ? phoneViewport.current
      : rowWidth !== undefined && rowWidth > 0
        ? rowWidth < PHONE_ROW_WIDTH
        : phoneViewport.current,
  );
  // Line two's text: on a phone the compact form when the row has one, else `meta`. Only one is
  // drawn, so line two is read once.
  const lineMeta = $derived(phone && metaCompact !== undefined ? metaCompact : meta);
  // Under `wrapMeta` a phone row's line two is the status, then the meta beside it when it fits and
  // whole on the line below when it doesn't, on the row's leading edge. The status is drawn once, either in
  // its column or at the start of line two, never both: a second copy would be a second image with
  // the same name to a screen reader and a second match to a text query. The script decides, from
  // the same row width as the phone form, and the stylesheet keys line two's span on the class this
  // sets, so the placement and its styles cannot disagree. A row with no text line two (none, or a
  // failure) keeps its status in the column.
  const statusInline = $derived(
    isLines &&
      wrapMeta &&
      status !== undefined &&
      statusPlacement === 'leading' &&
      phone &&
      error === undefined &&
      (description !== undefined || lineMeta !== undefined),
  );
  const hasActions = $derived(actions !== undefined && actions.length > 0);
  // The documented narrow action row is for one data action without a trailing snippet. A snippet
  // can instead be a switch or an icon control that needs to remain beside its text.
  const hasSingleAction = $derived(trailing === undefined && (actions?.length ?? 0) === 1);
  // On a phone two or more actions are one menu button, unless the row asks to keep them as
  // buttons. One action stays its own compact secondary button: a menu holding one item is a
  // glyph that hides the only thing the row can do.
  const actionsAsMenu = $derived(
    hasActions && phone && phoneActions !== 'buttons' && (actions?.length ?? 0) >= 2,
  );
  const actionsAsPhoneButtons = $derived(hasActions && phone && phoneActions === 'buttons');
  // Actions drawn as buttons beside the text (the default off a phone, and a phone's one action).
  // In a narrow row they take a line of their own under the text (`--action-buttons`, below).
  const actionsAsButtons = $derived(hasActions && !actionsAsMenu && !actionsAsPhoneButtons);
  const errorId = $derived(`${generatedId}-error`);
  const keyedActions = $derived(keyActions(actions ?? []));
  let row: HTMLLIElement | undefined;

  followActionFocus({
    scope: generatedId,
    track: () => {
      void [actionsAsMenu, isBand];
      for (const action of actions ?? []) void [action.key, action.href];
    },
    owner: () => row,
    inMenu: () => actionsAsMenu,
  });

  /** Blocks a disabled action's click, as `aria-disabled` alone does not. */
  function guardDisabled(action: NonNullable<StackedListItemProps['actions']>[number]) {
    return (event: MouseEvent) => {
      if (action.disabled) {
        event.preventDefault();
        return;
      }
      action.onclick?.(event);
    };
  }

  // Filter out any attributes that TypeScript already blocks but which could
  // leak through at runtime (e.g. from dynamic spreads or JS consumers).
  // Strips on* event handlers plus role and tabindex to prevent the <li> from
  // becoming interactive — matching the accessibility contract in the a11y docs.
  // `rest` is already typed as `ForwardedLiAttributes` (no on* keys), so the
  // inferred record from `Object.fromEntries` needs no assertion to spread.
  // $derived so the filtered set re-evaluates when rest changes.
  const safeRest = $derived(
    Object.fromEntries(
      Object.entries(rest).filter(([key]) => !key.startsWith('on') && !BLOCKED_ATTRS.has(key)),
    ),
  );

  // Compose `rel` for the title anchor. When target matches "_blank"
  // (case-insensitive), merge "noopener" and "noreferrer" into whatever the
  // consumer supplied, deduplicating tokens so reverse-tabnapping protection is
  // never silently dropped. Mirrors the sibling grid-list-item. $derived so it
  // re-evaluates when target or rel changes.
  const resolvedRel = $derived.by(() => {
    if (target?.toLowerCase() !== '_blank') return rel;
    const tokens = new Set((rel ?? '').split(/\s+/).filter(Boolean));
    tokens.add('noopener');
    tokens.add('noreferrer');
    return [...tokens].join(' ');
  });
</script>

{#snippet timeContent()}
  {#if timeParts !== undefined}<span class="cinder-stacked-list-item__time-text"
      >{#each timeParts as part, index (index)}{#if index > 0}{' '}{/if}<span
          class="cinder-stacked-list-item__time-part">{part}</span
        >{/each}</span
    >{:else if typeof time === 'function'}{@render time()}{/if}
{/snippet}

{#snippet titleRegion()}
  {#if badge}
    <!-- The mark sits after the title, outside its clamp: the title gives way, the mark is never cut. -->
    <div class="cinder-stacked-list-item__title-row">
      {@render titleText()}
      <span class="cinder-stacked-list-item__badge">{@render badge()}</span>
    </div>
  {:else}
    {@render titleText()}
  {/if}
{/snippet}

{#snippet titleText()}
  <div
    class="cinder-stacked-list-item__title"
    data-cinder-title-lines={titleLines}
    title={lineTooltip}
    {@attach lineTooltip === undefined ? exposeCutTitle : undefined}
  >
    {#if linkHref !== undefined}
      <a
        class="cinder-stacked-list-item__title-link"
        href={linkHref}
        aria-current={selected ? 'true' : undefined}
        {target}
        rel={resolvedRel}
        {hreflang}
      >
        {@render title()}
      </a>
    {:else}
      {@render title()}
    {/if}
  </div>
{/snippet}

<li
  bind:this={row}
  class={classNames(
    'cinder-stacked-list-item',
    leading && 'cinder-stacked-list-item--has-leading',
    leading && leadingTone && 'cinder-stacked-list-item--has-leading-tile',
    (trailing || hasActions) && 'cinder-stacked-list-item--has-trailing',
    trailing && trailingGlyph && !hasActions && 'cinder-stacked-list-item--trailing-glyph',
    isLines && 'cinder-stacked-list-item--lines',
    isLines && reservesStatusColumn && 'cinder-stacked-list-item--status-column',
    isLines && status && 'cinder-stacked-list-item--has-status',
    isLines &&
      !description &&
      !lineMeta &&
      error === undefined &&
      'cinder-stacked-list-item--no-line-two',
    isBand && 'cinder-stacked-list-item--band',
    error !== undefined && 'cinder-stacked-list-item--failed',
    details !== undefined && 'cinder-stacked-list-item--group',
    details !== undefined && `cinder-stacked-list-item--tone-${tone}`,
    selected && 'cinder-stacked-list-item--selected',
    wrapMeta && 'cinder-stacked-list-item--wrap-meta',
    statusInline && 'cinder-stacked-list-item--status-inline',
    isLines && `cinder-stacked-list-item--status-${statusPlacement}`,
    linkHref !== undefined && 'cinder-stacked-list-item--linked',
    hasSingleAction && 'cinder-stacked-list-item--single-action',
    actionsAsMenu && 'cinder-stacked-list-item--collapsed-actions',
    actionsAsPhoneButtons && 'cinder-stacked-list-item--phone-buttons',
    actionsAsButtons && 'cinder-stacked-list-item--action-buttons',
    className,
  )}
  data-cinder-density={resolvedDensity}
  data-cinder-phone={phone ? '' : undefined}
  data-cinder-phone-width={viewportWidth ? 'viewport' : undefined}
  data-cinder-viewport-phone={statusPlacement === 'line-two' && phoneViewport.current
    ? ''
    : undefined}
  data-cinder-expanded={details !== undefined ? hydratedExpandedAttribute(expanded) : undefined}
  data-cinder-selected={selected ? '' : undefined}
  aria-current={selected && linkHref === undefined ? 'true' : undefined}
  title={rowTooltip}
  {...safeRest}
  {@attach measureRow}
>
  {#if isBand}
    <div class="cinder-stacked-list-item__band-line">
      {#if status}
        <div class="cinder-stacked-list-item__band-status">{@render status()}</div>
      {/if}
      <details
        class="cinder-stacked-list-item__disclosure-details"
        {...servedDisclosureAttributes(expanded)}
        {@attach readDisclosure}
      >
        <summary
          bind:this={disclosureSummary}
          class="cinder-stacked-list-item__band-surface"
          onclickcapture={handleSummaryClick}
        >
          <span class="cinder-stacked-list-item__band-toggle">
            <span class="cinder-stacked-list-item__when-closed">
              <ChevronRight size={14} aria-hidden="true" />
            </span>
            <span class="cinder-stacked-list-item__when-open">
              <ChevronDown size={14} aria-hidden="true" />
            </span>
            <span class="cinder-stacked-list-item__band-title" title={tooltip}
              >{@render title()}</span
            >
            {#if meta}
              <span class="cinder-stacked-list-item__band-meta" title={metaTooltip}
                >{@render meta()}</span
              >
            {/if}
            <span class="cinder-stacked-list-item__band-label">
              <span class="cinder-stacked-list-item__when-closed">{expandLabel}</span>
              <span class="cinder-stacked-list-item__when-open">{collapseLabel}</span>
            </span>
          </span>
        </summary>
      </details>
    </div>
    <div
      bind:this={detailsRegion}
      class="cinder-stacked-list-item__details"
      hidden={stateRead ? hydratedHiddenAttribute(expanded) : undefined}
    >
      {#if details}{@render details()}{/if}
    </div>
  {:else}
    <div class="cinder-stacked-list-item__layout">
      {#if isLines && status && !statusInline}
        <div class="cinder-stacked-list-item__status">
          {@render status()}
        </div>
      {/if}
      {#if leading}
        <div class="cinder-stacked-list-item__leading">
          {#if leadingTone}
            <span
              class="cinder-stacked-list-item__leading-tile"
              data-cinder-tone={leadingTone}
              aria-hidden="true"
            >
              {@render leading()}
            </span>
          {:else}
            {@render leading()}
          {/if}
        </div>
      {/if}
      <div class="cinder-stacked-list-item__body">
        {@render titleRegion()}
        {#if isLines}
          {#if details}
            <!-- The whole time cell is the summary. The `<details>` holds it alone: what it opens
                 follows line two, as the screen draws it, so reading and Tab order match. -->
            <details
              class="cinder-stacked-list-item__disclosure-details"
              {...servedDisclosureAttributes(expanded)}
              {@attach readDisclosure}
            >
              <summary
                bind:this={disclosureSummary}
                class="cinder-stacked-list-item__time cinder-stacked-list-item__disclosure-summary"
                onclickcapture={handleSummaryClick}
              >
                {@render timeContent()}
                <span class="cinder-stacked-list-item__disclosure">
                  <span class="cinder-stacked-list-item__when-closed">
                    {expandLabel}
                    <ChevronDown size={14} aria-hidden="true" />
                  </span>
                  <span class="cinder-stacked-list-item__when-open">
                    {collapseLabel}
                    <ChevronUp size={14} aria-hidden="true" />
                  </span>
                </span>
              </summary>
            </details>
          {:else if time}
            <div class="cinder-stacked-list-item__time">{@render timeContent()}</div>
          {/if}
          {#if error !== undefined}
            <div class="cinder-stacked-list-item__line-two cinder-stacked-list-item__error">
              <span class="cinder-stacked-list-item__error-glyph" aria-hidden="true">
                <TriangleAlert size={14} />
              </span>
              <span id={errorId} class="cinder-stacked-list-item__error-message">{error}</span>
              {#if onRetry}
                <Button
                  variant="secondary"
                  size="sm"
                  aria-describedby={errorId}
                  onclick={() => onRetry?.()}
                >
                  {retryLabel}
                </Button>
              {/if}
            </div>
          {:else if description || lineMeta}
            <div class="cinder-stacked-list-item__line-two" title={lineMetaTooltip}>
              {#if statusInline && status}
                <!-- The row's only copy of its status in this form (see `statusInline`). -->
                <span class="cinder-stacked-list-item__status-inline">{@render status()}</span>
              {/if}
              {#if description}
                <div
                  class="cinder-stacked-list-item__description"
                  {@attach lineMetaTooltip === undefined ? exposeCutTitle : undefined}
                >
                  {@render description()}
                </div>
              {/if}
              {#if lineMeta}
                <div
                  class="cinder-stacked-list-item__meta"
                  data-cinder-meta-compact={lineMeta === metaCompact ? '' : undefined}
                  data-cinder-meta-lines={!wrapMeta && metaLines === 2 ? '2' : undefined}
                  {@attach lineMetaTooltip === undefined ? exposeCutTitle : undefined}
                >
                  {@render lineMeta()}
                </div>
              {/if}
            </div>
          {/if}
          {#if !details && detail && error === undefined}
            <div class="cinder-stacked-list-item__detail">{@render detail()}</div>
          {/if}
          {#if details}
            <div
              bind:this={detailsRegion}
              class="cinder-stacked-list-item__details"
              hidden={stateRead ? hydratedHiddenAttribute(expanded) : undefined}
            >
              {@render details()}
            </div>
          {/if}
        {:else}
          {#if description}
            <div
              class="cinder-stacked-list-item__description"
              title={lineMetaTooltip}
              {@attach lineMetaTooltip === undefined ? exposeCutTitle : undefined}
            >
              {@render description()}
            </div>
          {/if}
          {#if lineMeta}
            <div
              class="cinder-stacked-list-item__meta"
              title={lineMetaTooltip}
              {@attach lineMetaTooltip === undefined ? exposeCutTitle : undefined}
            >
              {@render lineMeta()}
            </div>
          {/if}
        {/if}
      </div>
      {#if trailing || hasActions}
        <div class="cinder-stacked-list-item__trailing">
          {#if trailing}{@render trailing()}{/if}
          {#if hasActions && actions}
            {#if actionsAsMenu}
              <Dropdown id={`${generatedId}-actions`} placement="bottom-end">
                <Dropdown.Trigger
                  class="cinder-stacked-list-item__actions-trigger"
                  caretVisible={false}
                  aria-label={actionsLabel}
                  data-cinder-action={actionMenuTriggerIdentity(generatedId)}
                >
                  <Ellipsis size={16} aria-hidden="true" />
                </Dropdown.Trigger>
                <Dropdown.Menu>
                  {#each keyedActions as { action, eachKey }, index (eachKey)}
                    {const reasonId = $derived(`${generatedId}-action-${index}-reason`)}
                    <Dropdown.Item
                      {...action.href !== undefined ? { href: action.href } : {}}
                      data-cinder-action={actionIdentity(generatedId, eachKey)}
                      data-changes={action.changes ? '' : undefined}
                      disabled={action.disabled}
                      title={action.disabled ? action.disabledReason : undefined}
                      aria-describedby={action.disabled && action.disabledReason
                        ? reasonId
                        : undefined}
                      onclick={action.onclick}
                    >
                      {action.label}
                      {#if action.disabled && action.disabledReason}
                        <span id={reasonId} class="cinder-stacked-list-item__reason"
                          >{action.disabledReason}</span
                        >
                      {/if}
                    </Dropdown.Item>
                  {/each}
                </Dropdown.Menu>
              </Dropdown>
            {:else}
              <span class="cinder-stacked-list-item__actions">
                {#each keyedActions as { action, eachKey }, index (eachKey)}
                  {const reasonId = $derived(`${generatedId}-action-${index}-reason`)}
                  {#if action.href !== undefined}
                    <Button
                      variant="secondary"
                      size="sm"
                      href={action.href}
                      data-cinder-action={actionIdentity(generatedId, eachKey)}
                      data-changes={action.changes ? '' : undefined}
                      aria-disabled={action.disabled ? 'true' : undefined}
                      aria-describedby={action.disabled && action.disabledReason
                        ? reasonId
                        : undefined}
                      title={action.disabled ? action.disabledReason : undefined}
                      onclick={guardDisabled(action)}
                    >
                      {action.label}
                    </Button>
                  {:else}
                    <Button
                      variant="secondary"
                      size="sm"
                      data-cinder-action={actionIdentity(generatedId, eachKey)}
                      data-changes={action.changes ? '' : undefined}
                      aria-disabled={action.disabled ? 'true' : undefined}
                      aria-describedby={action.disabled && action.disabledReason
                        ? reasonId
                        : undefined}
                      title={action.disabled ? action.disabledReason : undefined}
                      onclick={guardDisabled(action)}
                    >
                      {action.label}
                    </Button>
                  {/if}
                  {#if action.disabled && action.disabledReason}
                    <span id={reasonId} class="cinder-stacked-list-item__reason"
                      >{action.disabledReason}</span
                    >
                  {/if}
                {/each}
              </span>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</li>
