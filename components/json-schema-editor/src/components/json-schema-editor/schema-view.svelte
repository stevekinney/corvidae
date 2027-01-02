<script lang="ts" module>
  export type { SchemaViewProps } from './schema-view.types.ts';
</script>

<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { SvelteSet } from 'svelte/reactivity';

  import type { SchemaViewFact, SchemaViewField } from './schema-view-fields.ts';
  import type { SchemaViewProps } from './schema-view.types.ts';

  import CodeBlock from '@lostgradient/code-block/components/code-block/code-block.svelte';
  import Collapsible from '@lostgradient/collapsible/components/collapsible/collapsible.svelte';
  import EmptyState from '@lostgradient/empty-state/components/empty-state/empty-state.svelte';
  import JsonViewer from '@lostgradient/json-viewer/components/json-viewer/json-viewer.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import RequiredMarker from '@lostgradient/foundation/_internal/required-marker.svelte';
  import { partitionRequiredFields, readSchemaFields } from './schema-view-fields.ts';
  import './schema-view.css';

  let {
    schema,
    label = 'Schema',
    maxDepth = 8,
    rawLabel = 'JSON schema',
    emptyLabel = 'This schema takes no fields, so there is nothing to fill in.',
    caption,
    layout = 'table',
    raw = 'collapsed',
    class: className,
    ...rest
  }: SchemaViewProps = $props();

  /** The raw document as the code block shows it: indented JSON, read only when it is shown. */
  const rawText = $derived(raw === 'beside' ? (JSON.stringify(schema, null, 2) ?? 'null') : '');

  /** One row of the grid: a field, how deep it sits, and the labels of the fields above it. */
  type Row = {
    field: SchemaViewField;
    depth: number;
    ancestors: string[];
    /** True for the first optional row after the required rows: the hairline sits above it. */
    startsOptional: boolean;
  };

  const baseId = $props.id();
  const expanded = new SvelteSet<string>();
  // Nested fields show by default; a parent's fold control hides them.
  const folded = new SvelteSet<string>();

  function flatten(
    entries: readonly SchemaViewField[],
    depth: number,
    ancestors: string[],
    into: Row[],
  ): void {
    for (const field of entries) {
      into.push({ field, depth, ancestors, startsOptional: false });
      if (folded.has(field.path)) continue;
      flatten(field.fields, depth + 1, [...ancestors, field.label], into);
    }
  }

  function toggleFold(path: string): void {
    if (folded.has(path)) folded.delete(path);
    else folded.add(path);
  }

  // Required fields read first, then a single hairline, then the rest. Only the top level is
  // reordered; a nested object keeps the order the schema declares.
  const rows = $derived.by((): Row[] => {
    const { required, optional } = partitionRequiredFields(readSchemaFields(schema, maxDepth));
    const result: Row[] = [];
    flatten(required, 0, [], result);
    const firstOptional = result.length;
    flatten(optional, 0, [], result);
    const first = result[firstOptional];
    if (first && firstOptional > 0) first.startsOptional = true;
    return result;
  });

  function toggle(path: string): void {
    if (expanded.has(path)) expanded.delete(path);
    else expanded.add(path);
  }
</script>

{#snippet factText(fact: SchemaViewFact)}
  <!-- "Default `thorough`": the words, then any values in the code face, comma separated. -->
  <span class="cinder-schema-view__fact">
    {fact.label}
    {#if fact.detail !== undefined}{fact.detail}{/if}
    {#each fact.values ?? [] as value, index (index)}
      <code class="cinder-schema-view__value">{value}</code
      >{#if index < (fact.values?.length ?? 0) - 1}{', '}{/if}
    {/each}
  </span>
{/snippet}

{#snippet foldControl(field: SchemaViewField)}
  {const shown = $derived(!folded.has(field.path))}
  <button
    type="button"
    class="cinder-schema-view__fold"
    aria-expanded={shown}
    aria-label={`${shown ? 'Hide' : 'Show'} the fields of ${field.label}`}
    onclick={() => toggleFold(field.path)}
  >
    <ChevronRight size={14} strokeWidth={2.25} aria-hidden="true" />
  </button>
{/snippet}

{#snippet about(field: SchemaViewField, textId: string)}
  {const open = $derived(expanded.has(field.path))}
  {#if field.summary}
    <span class="cinder-schema-view__description">{field.summary}</span>
    {#if field.detail}
      <!-- The text More reveals is its own element, hidden while collapsed, so the button's
           aria-expanded and aria-controls always describe something that is really shown or hidden. -->
      <span id={textId} class="cinder-schema-view__detail" hidden={!open}>{' '}{field.detail}</span>
      {' '}<button
        type="button"
        class="cinder-schema-view__toggle"
        aria-expanded={open}
        aria-controls={textId}
        aria-label={`${open ? 'Less' : 'More'} about ${field.label}`}
        onclick={() => toggle(field.path)}>{open ? 'Less' : 'More'}</button
      >
    {/if}
  {/if}
  {#if field.facts.length > 0}
    <span class="cinder-schema-view__facts">
      {#each field.facts as fact, factIndex (factIndex)}
        {@render factText(fact)}{' '}
      {/each}
    </span>
  {/if}
  {#if field.truncated}
    <p class="cinder-schema-view__truncated">
      Nested fields are not shown here. They are in the raw schema.
    </p>
  {/if}
{/snippet}

{#snippet fieldRows()}
  <!-- One unframed row per field: the name flush with the text above, the word Required, the type in
       plain words, and the description and rules on the line below. -->
  <ul class="cinder-schema-view__list" aria-label={label}>
    {#each rows as row, index (row.field.path)}
      {const field = $derived(row.field)}
      <li
        class="cinder-schema-view__item"
        data-cinder-depth={row.depth}
        data-cinder-required={field.required || undefined}
        data-cinder-group-start={row.startsOptional || undefined}
        style:--_cinder-schema-view-depth={row.depth}
      >
        <div class="cinder-schema-view__name-line">
          {#if row.ancestors.length > 0}
            <span class="cinder-sr-only">{`${row.ancestors.join(' › ')} › `}</span>
          {/if}
          <span class="cinder-schema-view__label" title={field.label}>{field.label}</span>
          {#if field.required}
            <span class="cinder-schema-view__required-word">Required</span>
          {/if}
          <span class="cinder-schema-view__kind-word" data-cinder-kind={field.kind}
            >{field.typeMark}</span
          >
          {#if field.fields.length > 0}
            {@render foldControl(field)}
          {/if}
        </div>
        {#if field.summary || field.facts.length > 0 || field.truncated}
          <div class="cinder-schema-view__item-about">
            {@render about(field, `${baseId}-${index}`)}
          </div>
        {/if}
      </li>
    {/each}
  </ul>
  {#if caption}
    <p class="cinder-schema-view__caption">{caption}</p>
  {/if}
{/snippet}

{#snippet rawDisclosure()}
  <Collapsible
    lazy
    variant="flat"
    animated={false}
    trigger={rawLabel}
    class="cinder-schema-view__raw"
  >
    <div class="cinder-schema-view__document">
      <JsonViewer value={schema} initialDepth={2} />
    </div>
  </Collapsible>
{/snippet}

{#snippet fields()}
  {#if rows.length > 0 && layout === 'rows'}
    {@render fieldRows()}
  {:else if rows.length > 0}
    <div class="cinder-schema-view__frame">
      <div class="cinder-schema-view__grid" role="table" aria-label={label}>
        <div class="cinder-schema-view__group" role="rowgroup">
          <div class="cinder-schema-view__row cinder-schema-view__row--header" role="row">
            <div class="cinder-schema-view__cell" role="columnheader">Field</div>
            <div class="cinder-schema-view__cell" role="columnheader">Type</div>
            <div class="cinder-schema-view__cell" role="columnheader">Description</div>
          </div>
        </div>
        <div class="cinder-schema-view__group" role="rowgroup">
          {#each rows as row, index (row.field.path)}
            {const field = $derived(row.field)}
            <div
              class="cinder-schema-view__row"
              role="row"
              data-cinder-depth={row.depth}
              data-cinder-required={field.required || undefined}
              data-cinder-group-start={row.startsOptional || undefined}
              style:--_cinder-schema-view-depth={row.depth}
            >
              <div class="cinder-schema-view__cell cinder-schema-view__field" role="rowheader">
                {#if field.fields.length > 0}
                  {@render foldControl(field)}
                {/if}
                {#if row.ancestors.length > 0}
                  <span class="cinder-sr-only">{`${row.ancestors.join(' › ')} › `}</span>
                {/if}
                <!-- The marker is inside the label's own text flow, so a name that wraps keeps it
                     after its last word instead of stranding it at the end of the first line. -->
                <span class="cinder-schema-view__label" title={field.label}
                  >{field.label}{#if field.required}<span
                      class="cinder-schema-view__required"
                      role="img"
                      aria-label="Required"><RequiredMarker /></span
                    >{/if}</span
                >
              </div>
              <div class="cinder-schema-view__cell cinder-schema-view__kind" role="cell">
                <span class="cinder-schema-view__type" data-cinder-kind={field.kind}
                  >{field.typeMark}</span
                >
              </div>
              <div class="cinder-schema-view__cell cinder-schema-view__about" role="cell">
                {@render about(field, `${baseId}-${index}`)}
              </div>
            </div>
          {/each}
        </div>
      </div>
      {#if rows.some((row) => row.field.required)}
        <!-- The key to the asterisk. Each one already says Required to a screen reader. -->
        <p class="cinder-schema-view__legend" aria-hidden="true">
          <RequiredMarker />
          Required
        </p>
      {/if}
      {#if caption}
        <p class="cinder-schema-view__caption">{caption}</p>
      {/if}
      {#if raw === 'collapsed'}
        <!-- Inside the table's frame, as its footer row, so the toggle reads as part of the table
             it governs and never as the heading of the next one. -->
        {@render rawDisclosure()}
      {/if}
    </div>
  {:else}
    <EmptyState title={emptyLabel} />
  {/if}
{/snippet}

<section
  {...rest}
  class={classNames('cinder-schema-view', className)}
  aria-label={label}
  data-cinder-layout={layout}
  data-cinder-raw={raw}
>
  {#if raw === 'beside'}
    <!-- The fields and the document side by side when the view is wide, stacked when it is not; the
         document is open either way. -->
    <div class="cinder-schema-view__split">
      <div class="cinder-schema-view__fields">
        {@render fields()}
      </div>
      <div class="cinder-schema-view__source">
        <p class="cinder-schema-view__source-title">{rawLabel}</p>
        <CodeBlock
          code={rawText}
          language="json"
          languageLabelVisible={false}
          copyable
          copyFloating
          wrap
          class="cinder-schema-view__code"
        />
      </div>
    </div>
  {:else}
    {@render fields()}
    {#if raw === 'collapsed' && !(rows.length > 0 && layout !== 'rows')}
      {@render rawDisclosure()}
    {/if}
  {/if}
</section>
