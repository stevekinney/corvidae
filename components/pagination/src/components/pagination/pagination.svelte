<script lang="ts" module>
  export type { PaginationProps } from './pagination.types.ts';
</script>

<script lang="ts">
  import type { PaginationProps } from './pagination.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { formatNumber } from '@lostgradient/foundation/utilities/format-number.ts';
  import './pagination.css';

  let {
    currentPage = $bindable(1),
    onCurrentPageChange,
    totalPages,
    hasPreviousPage,
    hasNextPage = false,
    totalCount,
    countLabel,
    buildHref,
    onPrevious,
    onNext,
    class: customClassName,
    ...rest
  }: PaginationProps = $props();

  const mergedClassName = $derived(classNames('cinder-pagination', customClassName));

  // Callback mode: the caller keeps the offset or cursors and is told when the user asks for
  // the previous or next page. The component never writes `currentPage` and has no page numbers
  // to jump to, so each direction is enabled only when its callback exists and its availability
  // flag is set; a direction with no callback would otherwise be a button that does nothing.
  const callbackMode = $derived(onPrevious !== undefined || onNext !== undefined);

  // The cursor hrefs are read off the rest props, not destructured above, because only there can a
  // passed `undefined` be told from a missing prop: a single page of results has neither cursor and
  // is still in link mode.
  const cursorLinkMode = $derived(
    buildHref === undefined && !callbackMode && ('previousHref' in rest || 'nextHref' in rest),
  );
  const linkMode = $derived(buildHref !== undefined || cursorLinkMode);
  const { previousHref, nextHref, ...navAttributes } = $derived(rest);

  const canGoPrevious = $derived(
    callbackMode
      ? onPrevious !== undefined && (hasPreviousPage ?? false)
      : currentPage > 1 && (totalPages === undefined ? (hasPreviousPage ?? true) : true),
  );
  const canGoNext = $derived(
    callbackMode
      ? onNext !== undefined && hasNextPage
      : totalPages === undefined
        ? hasNextPage
        : currentPage < totalPages,
  );

  /**
   * Build the list of page items to render.
   *
   * Strategy: always show pages 1, totalPages, and the current page window
   * (currentPage ± 1). Fill gaps with ellipses. For small page counts
   * (≤ 7) render every page without ellipses to keep the control legible.
   */
  type PageItem = number | 'ellipsis-start' | 'ellipsis-end';

  const pageItems = $derived.by((): PageItem[] => {
    if (totalPages === undefined) return [currentPage];
    if (totalPages <= 1) return [];

    // For small ranges, show every page.
    if (totalPages <= 7) {
      const pages: PageItem[] = [];
      for (let index = 1; index <= totalPages; index++) pages.push(index);
      return pages;
    }

    const items = new Set<number>();
    // Always include boundary pages.
    items.add(1);
    items.add(totalPages);
    // Include a window around the current page.
    for (
      let index = Math.max(1, currentPage - 1);
      index <= Math.min(totalPages, currentPage + 1);
      index++
    ) {
      items.add(index);
    }

    const sorted = Array.from(items);
    sorted.sort((left, right) => left - right);

    const result: PageItem[] = [];
    for (let index = 0; index < sorted.length; index++) {
      const current = sorted[index] as number;
      const previous = sorted[index - 1] as number | undefined;

      if (index > 0 && previous !== undefined) {
        const gap = current - previous;
        if (gap === 2) {
          // A gap of exactly 2 means there is a single page between them — render it directly
          // rather than inserting an ellipsis that would hide just one number.
          result.push(previous + 1);
        } else if (gap > 2) {
          result.push(index === 1 ? 'ellipsis-start' : 'ellipsis-end');
        }
      }

      result.push(current);
    }

    return result;
  });

  function goToPage(page: number): void {
    if (page < 1 || (totalPages !== undefined && page > totalPages) || page === currentPage) return;
    currentPage = page;
    onCurrentPageChange?.(page);
  }

  // Where the step links go; `undefined` is an unavailable step.
  const previousTarget = $derived(
    buildHref === undefined ? previousHref : canGoPrevious ? buildHref(currentPage - 1) : undefined,
  );
  const nextTarget = $derived(
    buildHref === undefined ? nextHref : canGoNext ? buildHref(currentPage + 1) : undefined,
  );
</script>

{#snippet chevron(points: string)}
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <polyline {points} />
  </svg>
{/snippet}

{#snippet stepLink(href: string | undefined, rel: 'prev' | 'next', label: string, points: string)}
  <!-- An anchor with no href has no role, so an unavailable step names its own to keep its label. -->
  <a
    class="cinder-pagination__step"
    aria-label={label}
    {href}
    rel={href === undefined ? undefined : rel}
    role={href === undefined ? 'link' : undefined}
    aria-disabled={href === undefined ? 'true' : undefined}
  >
    {@render chevron(points)}
  </a>
{/snippet}

<nav class={mergedClassName} aria-label="Pagination" {...navAttributes}>
  {#if totalCount !== undefined}
    <p class="cinder-pagination__count" aria-live="polite">
      {countLabel ? countLabel(totalCount) : `${formatNumber(totalCount)} results`}
    </p>
  {/if}

  <div class="cinder-pagination__controls">
    <!-- Previous -->
    {#if linkMode}
      {@render stepLink(previousTarget, 'prev', 'Go to previous page', '15 18 9 12 15 6')}
    {:else}
      <button
        type="button"
        class="cinder-pagination__step"
        aria-label="Go to previous page"
        disabled={!canGoPrevious}
        onclick={() => (callbackMode ? onPrevious?.() : goToPage(currentPage - 1))}
      >
        {@render chevron('15 18 9 12 15 6')}
      </button>
    {/if}

    {#if callbackMode || cursorLinkMode}
      {#if totalPages !== undefined}
        <p class="cinder-pagination__position" aria-live="polite">
          Page {currentPage} of {totalPages}
        </p>
      {/if}
    {:else}
      <!-- The page list gives way to this label under a narrow container (COR-2921), so a
           person on a phone still reads where they are. A wide container shows the list alone.
           Without `totalPages` the page count is unknown, so the label says only "Page N". -->
      <p class="cinder-pagination__position cinder-pagination__position--compact">
        {totalPages === undefined ? `Page ${currentPage}` : `Page ${currentPage} of ${totalPages}`}
      </p>
      <!-- Page numbers: links with `buildHref`, else buttons. -->
      <ul class="cinder-pagination__pages" role="list">
        {#each pageItems as item (typeof item === 'string' ? item : `page-${item}`)}
          {#if typeof item === 'string'}
            <li class="cinder-pagination__ellipsis-item" aria-hidden="true">
              <span class="cinder-pagination__ellipsis">&hellip;</span>
            </li>
          {:else}
            {const isCurrent = $derived(item === currentPage)}
            {const label = $derived(
              isCurrent ? `Page ${item}, current page` : `Go to page ${item}`,
            )}
            <li>
              {#if buildHref}
                <a
                  class="cinder-pagination__page"
                  href={buildHref(item)}
                  aria-label={label}
                  aria-current={isCurrent ? 'page' : undefined}
                  data-cinder-current={isCurrent ? '' : undefined}
                >
                  {item}
                </a>
              {:else}
                <button
                  type="button"
                  class="cinder-pagination__page"
                  aria-label={label}
                  aria-current={isCurrent ? 'page' : undefined}
                  data-cinder-current={isCurrent ? '' : undefined}
                  onclick={() => goToPage(item)}
                >
                  {item}
                </button>
              {/if}
            </li>
          {/if}
        {/each}
      </ul>
    {/if}

    <!-- Next -->
    {#if linkMode}
      {@render stepLink(nextTarget, 'next', 'Go to next page', '9 18 15 12 9 6')}
    {:else}
      <button
        type="button"
        class="cinder-pagination__step"
        aria-label="Go to next page"
        disabled={!canGoNext}
        onclick={() => (callbackMode ? onNext?.() : goToPage(currentPage + 1))}
      >
        {@render chevron('9 18 15 12 9 6')}
      </button>
    {/if}
  </div>
</nav>
