<script lang="ts" module>
  export type { CitationLabels, CitationProps, CitationSource } from './citation.types.ts';
</script>

<script lang="ts">
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { tick } from 'svelte';

  import {
    PHONE_VIEWPORT_BREAKPOINT,
    useViewportBelow,
  } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { default as Popover } from '@lostgradient/popover/components/popover/index.ts';

  import { resolveCitationLink } from './citation-link.ts';
  import type { CitationProps, CitationSource } from './citation.types.ts';
  import './citation.css';

  let {
    sources = [],
    label = 'Sources',
    labels,
    markerLabel,
    chip = false,
    current,
    inPlace = false,
    expanded = $bindable(false),
    onExpandedChange,
    closeOnSourceRemoval = false,
    onExitComplete,
    children,
    class: customClassName,
    ...rest
  }: CitationProps = $props();
  const instanceId = $props.id();
  const panelId = `cinder-citation-${instanceId}`;
  let open = $state(false);
  let markerElement = $state<HTMLButtonElement | null>(null);
  let panelElement = $state<HTMLElement | null>(null);
  let preserveMarkerForClose = $state(false);
  let previousSourceKeys: string[] | undefined;
  const phone = useViewportBelow(() => PHONE_VIEWPORT_BREAKPOINT);
  // On a phone the sources open in the sheet whatever `inPlace` says; wider, `inPlace` keeps them
  // under the marker instead of in a floating popover. An open list stays where it opened when the
  // viewport crosses that width: the two are different elements, and a switch would close it.
  let openedHere = $state(false);
  let openedOver = $state(false);
  const placedHere = $derived(inPlace && !openedOver && (openedHere || !phone.current));
  $effect.pre(() => {
    if (!inPlace || !expanded) openedHere = false;
    else if (!phone.current) openedHere = true;
  });
  const markerDisabled = $derived(sources.length === 0 && !preserveMarkerForClose);
  const noLinkText = $derived(labels?.noLink ?? 'Internal document, no public link');
  const unsafeLinkText = $derived(
    labels?.unsafeLink ?? "Link hidden: the address isn't a safe web link",
  );
  const currentIndex = $derived(
    current !== undefined && Number.isInteger(current) && current >= 0 && current < sources.length
      ? current
      : undefined,
  );
  const isOpen = $derived(placedHere ? expanded && sources.length > 0 : open);

  function sourceKey(entry: CitationSource): string {
    return `${entry.url ?? ''}\u0000${entry.label}\u0000${entry.detail ?? ''}`;
  }

  // A row keeps its place in the DOM when an earlier source is withdrawn, so a reader's focus stays
  // on the row it was on: its key is the source's own fields and which copy of a duplicate it is.
  const rowKeys = $derived.by(() => {
    const seen = new Map<string, number>();
    return sources.map((entry) => {
      const identity = sourceKey(entry);
      const copy = seen.get(identity) ?? 0;
      seen.set(identity, copy + 1);
      return `${identity}\u0000${copy}`;
    });
  });

  function toggle(): void {
    if (sources.length === 0) return;
    if (placedHere) {
      expanded = !expanded;
      onExpandedChange?.(expanded);
    } else {
      open = !open;
      if (open) openedOver = true;
    }
  }

  /** The list over the page is gone. Under a viewport that grew meanwhile, the marker is drawn
      again in its own place, and keeps the focus it was just given back. */
  async function settleClosed(): Promise<void> {
    preserveMarkerForClose = false;
    const focused = markerElement !== null && document.activeElement === markerElement;
    openedOver = false;
    onExitComplete?.();
    await tick();
    if (focused && document.activeElement !== markerElement) markerElement?.focus();
  }

  $effect(() => {
    const keys = sources.map(sourceKey);
    if (
      closeOnSourceRemoval &&
      previousSourceKeys !== undefined &&
      previousSourceKeys.some((key) => !keys.includes(key))
    ) {
      open = false;
    }
    previousSourceKeys = keys;
    if (sources.length === 0) {
      if (open) {
        preserveMarkerForClose = true;
        open = false;
      }
    } else if (preserveMarkerForClose) {
      preserveMarkerForClose = false;
    }
  });

  // The list opens at the cited source: its row is scrolled into view, so a long list never hides
  // the one the reader followed a marker for.
  $effect(() => {
    const panel = panelElement;
    const index = currentIndex;
    if (panel === null || index === undefined) return;
    void (async () => {
      await tick();
      const row = panel.querySelectorAll<HTMLElement>('.cinder-citation__item')[index];
      if (typeof row?.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    })();
  });

  function trackPanel(element: HTMLElement): () => void {
    panelElement = element;
    return () => {
      if (panelElement === element) panelElement = null;
    };
  }
</script>

{#snippet sourceRow(entry: CitationSource)}
  {const link = $derived(resolveCitationLink(entry.url))}
  <strong class="cinder-citation__title" dir="auto">{entry.label}</strong>
  {#if link.kind === 'link'}
    <span class="cinder-citation__domain" dir="auto">{link.host ?? link.href}</span>
  {:else if link.kind === 'none'}
    <span class="cinder-citation__note">{noLinkText}</span>
  {:else}
    <span class="cinder-citation__note" data-cinder-link="rejected">{unsafeLinkText}</span>
  {/if}
  {#if entry.detail}
    <span class="cinder-citation__detail" dir="auto">{entry.detail}</span>
  {/if}
{/snippet}

{#snippet sourceList()}
  <ol class="cinder-citation__list">
    {#each sources as entry, index (rowKeys[index] ?? index)}
      {const link = $derived(resolveCitationLink(entry.url))}
      {const cited = $derived(index === currentIndex)}
      <li class="cinder-citation__item" data-cinder-current={cited ? '' : undefined}>
        {#if link.kind === 'link'}
          <a
            class="cinder-citation__row"
            href={link.href}
            aria-current={cited ? 'true' : undefined}
          >
            <span class="cinder-citation__row-text">{@render sourceRow(entry)}</span>
            <!-- The open-in-new glyph promises leaving the site, so a relative path, which stays on it, has none. -->
            {#if link.host !== undefined}
              <ExternalLink class="cinder-citation__glyph" aria-hidden="true" />
            {/if}
          </a>
        {:else}
          <div class="cinder-citation__row" aria-current={cited ? 'true' : undefined}>
            <span class="cinder-citation__row-text">{@render sourceRow(entry)}</span>
          </div>
        {/if}
      </li>
    {/each}
  </ol>
{/snippet}

{#snippet marker()}
  <button
    bind:this={markerElement}
    type="button"
    class="cinder-citation__marker"
    data-cinder-chip={chip ? '' : undefined}
    disabled={markerDisabled}
    onclick={toggle}
    aria-expanded={placedHere ? isOpen : undefined}
    aria-controls={placedHere ? panelId : undefined}
    aria-label={sources.length > 0
      ? (markerLabel ?? `${label} (${sources.length})`)
      : `${label} (${labels?.noSources ?? 'no sources'})`}
    ><span class="cinder-citation__marker-hit-target" aria-hidden="true"></span>{#if chip}<span
        class="cinder-citation__chip-label"
        >{#if children}{@render children()}{:else}{sources.length}{/if}</span
      >{:else if children}{@render children()}{:else}[{sources.length}]{/if}</button
  >
{/snippet}

<span
  class={classNames('cinder-citation', placedHere && 'cinder-citation--in-place', customClassName)}
  {...rest}
  >{#if placedHere}{@render marker()}{#if isOpen}<section
        id={panelId}
        class="cinder-citation__panel"
        aria-label={label}
        {@attach trackPanel}
      >
        {@render sourceList()}
      </section>{/if}{:else}<Popover
      lazy
      bind:open
      {label}
      triggerRef={markerElement}
      onExitComplete={settleClosed}
    >
      {#snippet trigger()}{@render marker()}{/snippet}
      <section class="cinder-citation__panel" aria-label={label} {@attach trackPanel}>
        {@render sourceList()}
      </section>
    </Popover>{/if}</span
>
