<script lang="ts" module>
  /**
   * Internal recursive node for JsonViewer. Not part of the public API;
   * consumers import JsonViewer directly.
   */
  export type JsonViewerNodeProps = {
    value: unknown;
    keyName?: string | number;
    depth: number;
    initialDepth: number;
    maxDepth: number;
    largeArrayAbove?: number | undefined;
    maxKeyLength?: number | undefined;
    maxStringLength?: number | undefined;
    position: number;
    setSize: number;
    root?: boolean;
  };
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Self from './_json-viewer-node.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { formatNumber } from '@lostgradient/foundation/utilities/format-number.ts';

  let {
    value,
    keyName,
    depth,
    initialDepth,
    maxDepth,
    largeArrayAbove,
    maxKeyLength,
    maxStringLength,
    position,
    setSize,
    root = false,
  }: JsonViewerNodeProps = $props();

  /** How many items of an array above `largeArrayAbove` stay on screen. */
  const LARGE_ARRAY_PREVIEW = 2;

  /** The longest whitespace-free string kept on one line instead of wrapping inside its characters. */
  const SHORT_TOKEN_LENGTH = 28;

  function cut(text: string, limit: number | undefined): string {
    return limit !== undefined && text.length > limit ? `${text.slice(0, limit)}…` : text;
  }

  const isObject = $derived(value !== null && typeof value === 'object');
  const isArray = $derived(Array.isArray(value));
  const tooDeep = $derived(depth >= maxDepth);

  // Seeded once from the initial depth vs. the configured initialDepth.
  let collapsed = $state(untrack(() => depth >= initialDepth));

  const allEntries = $derived.by(() => {
    if (!isObject || tooDeep) return [];
    if (isArray) {
      return (value as unknown[]).map((item, i) => [i, item] as const);
    }
    return Object.entries(value as Record<string, unknown>);
  });

  const previewing = $derived(
    isArray && largeArrayAbove !== undefined && allEntries.length > largeArrayAbove,
  );
  const entries = $derived(previewing ? allEntries.slice(0, LARGE_ARRAY_PREVIEW) : allEntries);
  const omittedCount = $derived(previewing ? allEntries.length - entries.length : 0);

  // The key label renders inside the <button> so the focus ring encloses the
  // full row label + caret. The aria-label on the button provides a distinguishing
  // accessible name from the key (when present) and the collection shape so
  // sibling toggles are tellable apart.
  const itemCount = $derived(allEntries.length);
  const collectionLabel = $derived(
    `${isArray ? 'array' : 'object'}, ${itemCount} ${itemCount === 1 ? 'item' : 'items'}`,
  );
  const toggleLabel = $derived(
    keyName === undefined ? collectionLabel : `${keyName}: ${collectionLabel}`,
  );
  const keyLabel = $derived(typeof keyName === 'string' ? cut(keyName, maxKeyLength) : keyName);

  /** A short string with no whitespace, such as a timestamp or an id, which reads best on one line. */
  function isShortToken(text: string): boolean {
    return text.length <= SHORT_TOKEN_LENGTH && !/\s/.test(text);
  }

  function valueClass(v: unknown): string {
    if (v === null) return 'null';
    if (typeof v === 'string') return 'string';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'boolean';
    return 'unknown';
  }
</script>

{#if isObject && !tooDeep}
  <!-- svelte-ignore a11y_role_has_required_aria_props -->
  <span
    class={classNames('cinder-json-viewer__node')}
    role="treeitem"
    aria-expanded={!collapsed}
    aria-label={toggleLabel}
    aria-level={depth + 1}
    aria-posinset={position}
    aria-setsize={setSize}
    tabindex={root ? 0 : -1}
  >
    <button
      type="button"
      class="cinder-json-viewer__toggle"
      aria-label={toggleLabel}
      tabindex="-1"
      onclick={() => (collapsed = !collapsed)}
    >
      {#if keyName !== undefined}
        <span class="cinder-json-viewer__key">{keyLabel}:</span>
      {/if}
      <!-- The caret, the opening brace and a collapsed summary with its closing brace are one unit:
           a narrow viewer moves the whole unit below a long key, never between its parts. -->
      <span class="cinder-json-viewer__head">
        <svg
          class="cinder-json-viewer__caret"
          data-cinder-collapsed={collapsed || undefined}
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path
            fill-rule="evenodd"
            d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06z"
            clip-rule="evenodd"
          ></path>
        </svg>
        <span class="cinder-json-viewer__brace">
          {isArray ? '[' : '{'}
        </span>
        {#if collapsed}
          <span class="cinder-json-viewer__summary"
            >… {itemCount} {itemCount === 1 ? 'item' : 'items'}</span
          >
          <span class="cinder-json-viewer__brace">{isArray ? ']' : '}'}</span>
        {/if}
      </span>
    </button>
    {#if !collapsed}
      <ul class="cinder-json-viewer__children" role="group">
        <!--
          For objects `k` is the property name — a stable, correct key. For arrays
          `k` is the index: JSON array elements carry no intrinsic identity, so if
          the consumer swaps in a different array each child's collapsed $state
          stays associated with its position rather than its value. This is an
          accepted tradeoff given arrays have no stable per-item key.
        -->
        {#each entries as [k, v], index (k)}
          <li role="none">
            <Self
              value={v}
              keyName={k}
              depth={depth + 1}
              {initialDepth}
              {maxDepth}
              {largeArrayAbove}
              {maxKeyLength}
              {maxStringLength}
              position={index + 1}
              setSize={allEntries.length}
            />
          </li>
        {/each}
        {#if omittedCount > 0}
          <li role="none">
            <span class="cinder-json-viewer__omitted">… {formatNumber(omittedCount)} more</span>
          </li>
        {/if}
      </ul>
      <span class="cinder-json-viewer__brace">{isArray ? ']' : '}'}</span>
    {/if}
  </span>
{:else if isObject && tooDeep}
  <!-- svelte-ignore a11y_role_has_required_aria_props -->
  <span
    class="cinder-json-viewer__node"
    role="treeitem"
    tabindex={root ? 0 : -1}
    aria-level={depth + 1}
    aria-posinset={position}
    aria-setsize={setSize}
  >
    {#if keyName !== undefined}
      <span class="cinder-json-viewer__key">{keyLabel}:</span>
    {/if}
    <span class="cinder-json-viewer__too-deep">…</span>
  </span>
{:else}
  <!-- svelte-ignore a11y_role_has_required_aria_props -->
  <span
    class="cinder-json-viewer__node"
    role="treeitem"
    tabindex={root ? 0 : -1}
    aria-level={depth + 1}
    aria-posinset={position}
    aria-setsize={setSize}
  >
    {#if keyName !== undefined}
      <span class="cinder-json-viewer__key">{keyLabel}:</span>
    {/if}
    <span
      class="cinder-json-viewer__value"
      data-cinder-type={valueClass(value)}
      data-cinder-unbreakable={typeof value === 'string' && isShortToken(value) ? '' : undefined}
    >
      {#if typeof value === 'string'}{JSON.stringify(cut(value, maxStringLength))}{:else}{String(
          value,
        )}{/if}
    </span>
  </span>
{/if}
