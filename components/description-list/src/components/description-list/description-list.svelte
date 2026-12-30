<script lang="ts" module>
  export type {
    DescriptionListEditable,
    DescriptionListEditorContext,
    DescriptionListItem,
    DescriptionListProps,
    DescriptionListVariant,
  } from './description-list.types.ts';
</script>

<script lang="ts">
  import type { DescriptionListEditable, DescriptionListProps } from './description-list.types.ts';
  import { phoneViewport } from '@lostgradient/foundation/_internal/phone-viewport.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { formatDate } from '@lostgradient/foundation/utilities/format-date.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Chip from '@lostgradient/chip/components/chip/chip.svelte';
  import CopyButton from '@lostgradient/copy-button/components/copy-button/copy-button.svelte';
  import { tick } from 'svelte';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import '@lostgradient/foundation/components/_label-value.css';
  import './description-list.css';

  let {
    items,
    variant = 'default',
    stack = false,
    sideBySide = false,
    density = 'comfortable',
    framed = false,
    divided = true,
    class: className,
    actions,
    ...rest
  }: DescriptionListProps = $props();

  /** The last characters an identifier always keeps, so two shortened IDs stay tellable apart. */
  const IDENTIFIER_TAIL_LENGTH = 4;

  function shortenIdentifier(value: string, requestedCharacters: number | undefined): string {
    // A caller can pass anything despite the types: keep a sane head length.
    const visibleCharacters =
      requestedCharacters !== undefined && Number.isFinite(requestedCharacters)
        ? Math.max(0, Math.floor(requestedCharacters))
        : 8;
    if (value.length <= visibleCharacters + IDENTIFIER_TAIL_LENGTH + 1) return value;
    return `${value.slice(0, visibleCharacters)}…${value.slice(-IDENTIFIER_TAIL_LENGTH)}`;
  }

  /**
   * An identifier's pieces, each ending at a separator (hyphen, colon, slash, underscore or dot).
   * The browser would not break after a hyphen that is followed by a digit (`oct-30-run-1`), so a
   * narrow column broke such an ID in the middle of a word; a break opportunity after every
   * separator makes it break only there, and only a piece longer than the line breaks anywhere.
   */
  function separatorSegments(value: string): string[] {
    return value.match(/[^-:/_.]*[-:/_.]|[^-:/_.]+$/g) ?? [value];
  }

  type ReadableTimestamp =
    { valid: true; iso: string; readable: string; exact: string } | { valid: false };

  function readTimestamp(
    value: Date | string | number,
    locale: string,
    timeZone: string,
  ): ReadableTimestamp {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return { valid: false };
    return {
      valid: true,
      iso: date.toISOString(),
      readable: formatDate(date, locale, {
        timeZone,
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }),
      exact: formatDate(date, locale, { timeZone, dateStyle: 'full', timeStyle: 'long' }),
    };
  }

  /** The name of a row's link: its term, and its value when the value is plain text. */
  function linkLabel(term: string, definition: unknown): string {
    return typeof definition === 'string' && definition !== '' ? `${term}: ${definition}` : term;
  }

  function systemTagLabel(count: number): string {
    return `${count} system ${count === 1 ? 'tag' : 'tags'}`;
  }

  // Editable rows: one editor is open at a time, named by its row's key. The value buttons are kept
  // by key so closing an editor can return focus to the value that opened it.
  let openKey = $state<string | number | undefined>();
  const triggers = new Map<string | number, HTMLElement>();
  let editorShell = $state<HTMLElement>();

  function trackTrigger(key: string | number) {
    return (element: HTMLElement) => {
      triggers.set(key, element);
      return () => {
        if (triggers.get(key) === element) triggers.delete(key);
      };
    };
  }

  function editableFor(key: string | number): DescriptionListEditable | undefined {
    const item = items.find((candidate) => (candidate.id ?? candidate.term) === key);
    const definition = item?.definition;
    return typeof definition === 'object' && 'type' in definition && definition.type === 'editable'
      ? definition
      : undefined;
  }

  async function openEditor(key: string | number) {
    // Replacing an open editor closes it, so its `onClose` runs for that row too.
    if (openKey !== undefined && openKey !== key) editableFor(openKey)?.onClose?.();
    openKey = key;
    await tick();
    // The editor takes focus so the keyboard is where the reader is looking.
    editorShell
      ?.querySelector<HTMLElement>(
        'details > summary:first-of-type, input:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      ?.focus();
  }

  async function closeEditor(key: string | number, definition: DescriptionListEditable) {
    if (openKey !== key) return;
    openKey = undefined;
    definition.onClose?.();
    await tick();
    triggers.get(key)?.focus();
  }

  // An open editor joins the shared Escape stack, so a drawer or dialog around the list does not
  // close with it, and a Select or Popover opened inside the editor (above it on the stack) gets
  // its Escape first.
  $effect(() => {
    const key = openKey;
    if (key === undefined) return;
    return pushEscapeHandler((event) => {
      event.preventDefault();
      const definition = editableFor(key);
      if (definition) void closeEditor(key, definition);
    });
  });

  function editableLabel(term: string, definition: DescriptionListEditable): string {
    const value = definition.value ?? '';
    return `Edit ${term}: ${value === '' ? (definition.emptyLabel ?? 'Not set') : value}`;
  }

  // The each-block keys on `item.id ?? item.term`. Two rows that share a term and
  // omit `id` collide, which Svelte surfaces as a hard `each_key_duplicate` error
  // in dev and as broken DOM reconciliation in production. Surface the misuse with
  // an actionable diagnostic before the reconciler trips, so the consumer is told
  // to supply `id` rather than left to debug a cryptic error.
  const duplicateKey = $derived.by(() => {
    const seen = new Set<string | number>();
    for (const item of items) {
      const key = item.id ?? item.term;
      if (seen.has(key)) return key;
      seen.add(key);
    }
    return undefined;
  });

  // Warn at most once per distinct duplicate key. devWarn does not dedupe, so without
  // this latch the effect would re-spam the console on every reactive update (item
  // edits, unrelated prop changes) while the duplicate persists.
  let lastWarnedDuplicateKey: string | undefined;
  $effect(() => {
    if (duplicateKey === undefined) {
      lastWarnedDuplicateKey = undefined;
      return;
    }
    if (duplicateKey !== lastWarnedDuplicateKey) {
      lastWarnedDuplicateKey = duplicateKey;
      devWarn(
        `[cinder/DescriptionList] Duplicate key "${duplicateKey}". Two items share a term and no \`id\`. Provide a unique \`id\` on each DescriptionListItem to avoid broken reconciliation.`,
      );
    }
  });
</script>

<dl
  {...rest}
  class={classNames('cinder-description-list', className)}
  data-cinder-variant={variant}
  data-cinder-stacked={stack || undefined}
  data-cinder-side-by-side={(sideBySide && !stack) || undefined}
  data-cinder-density={density}
  data-cinder-framed={framed || undefined}
  data-cinder-divided={divided ? undefined : 'false'}
  data-cinder-phone={(sideBySide && !stack && phoneViewport.current) || undefined}
>
  {#each items as item (item.id ?? item.term)}
    <div
      class="cinder-description-list__row"
      data-cinder-wide={item.wide || undefined}
      data-cinder-linked={item.href !== undefined || undefined}
    >
      <dt class={variant === 'narrow' ? 'cinder-sr-only' : 'cinder-_label-text'}>{item.term}</dt>
      <dd class="cinder-_value-text">
        <!-- The note's block follows the value's with no whitespace between them, and its space is
             its own, so a definition's text ends where its value or note does. -->
        <div class="cinder-description-list__definition">
          {#if typeof item.definition === 'string'}
            {item.definition}
          {:else if typeof item.definition === 'function'}
            {@render item.definition(item)}
          {:else if item.definition.type === 'editable'}
            {const editable = $derived(item.definition)}
            {const rowKey = $derived(item.id ?? item.term)}
            {#if openKey === rowKey}
              <!-- The editor is a group named for the term; Escape closes it through the Escape stack. -->
              <div
                class="cinder-description-list__editor"
                role="group"
                aria-label={`Edit ${item.term}`}
                bind:this={editorShell}
              >
                {@render editable.editor({ close: () => void closeEditor(rowKey, editable) })}
              </div>
            {:else}
              <button
                type="button"
                class="cinder-description-list__editable"
                data-cinder-empty={(editable.value ?? '') === '' || undefined}
                data-cinder-prompt={((editable.value ?? '') === '' &&
                  editable.emptyLabel !== undefined) ||
                  undefined}
                aria-label={editableLabel(item.term, editable)}
                aria-haspopup="true"
                aria-expanded="false"
                {@attach trackTrigger(rowKey)}
                onclick={() => void openEditor(rowKey)}
              >
                {(editable.value ?? '') === ''
                  ? (editable.emptyLabel ?? 'Not set')
                  : editable.value}
              </button>
            {/if}
          {:else if item.definition.type === 'timestamp'}
            {const timestamp = $derived(
              readTimestamp(
                item.definition.value,
                item.definition.locale ?? 'en-US',
                item.definition.timeZone ?? 'UTC',
              ),
            )}
            {#if timestamp.valid}
              <time
                class="cinder-description-list__timestamp"
                datetime={timestamp.iso}
                title={timestamp.exact}>{timestamp.readable}</time
              >
            {:else}
              <span class="cinder-description-list__empty">Invalid date</span>
            {/if}
          {:else if item.definition.type === 'code'}
            <code class="cinder-description-list__code">{item.definition.value}</code>
          {:else if item.definition.type === 'empty'}
            <span class="cinder-description-list__empty">{item.definition.label}</span>
          {:else if item.definition.type === 'identifier'}
            <span class="cinder-description-list__identifier-group">
              <code class="cinder-description-list__identifier" title={item.definition.value}
                >{#each separatorSegments(shortenIdentifier(item.definition.value, item.definition.visibleCharacters ?? 8)) as segment, index (index)}{segment}<wbr
                  />{/each}</code
              >
              <CopyButton
                appearance="inline"
                value={item.definition.value}
                label={`Copy ${item.term}`}
                copiedLabel={`${item.term} copied`}
              />
            </span>
          {:else}
            {const tags = $derived(item.definition)}
            <span class="cinder-description-list__tags">
              {#if tags.tags.length > 0}
                <ul class="cinder-description-list__tag-list" aria-label={item.term}>
                  {#each tags.tags as tag (tag)}
                    <!-- A tag longer than the row ends in an ellipsis and keeps its whole text as
                         its title, so it never runs out of the row. -->
                    <li class="cinder-description-list__tag" title={tag}>
                      <Chip label={tag} size="sm" />
                    </li>
                  {/each}
                </ul>
              {:else if !tags.systemTagCount && (tags.emptyLabel !== undefined || !tags.onAddTag)}
                <span class="cinder-description-list__empty">{tags.emptyLabel ?? 'No tags'}</span>
              {/if}
              {#if tags.systemTagCount}
                <span class="cinder-description-list__system-tags">
                  {systemTagLabel(tags.systemTagCount)}
                </span>
              {/if}
              {#if tags.onAddTag}
                <!-- A link at the value's own size: a small button read as a lesser value beside it. -->
                <Button variant="link" onclick={tags.onAddTag}>Add a tag</Button>
              {/if}
            </span>
          {/if}{#if (item.note !== undefined && item.note !== '') || (item.noteCode !== undefined && item.noteCode !== '')}{' '}<span
              class="cinder-description-list__note"
              >{#if item.noteCode !== undefined && item.noteCode !== ''}<code
                  class="cinder-description-list__note-code">{item.noteCode}</code
                >{#if item.note !== undefined && item.note !== ''}{' '}{/if}{/if}{item.note ??
                ''}</span
            >{/if}
        </div>
        {#if actions}
          <div class="cinder-description-list__actions">{@render actions(item)}</div>
        {/if}
        {#if item.href !== undefined}
          <a
            class="cinder-description-list__link"
            href={item.href}
            aria-label={linkLabel(item.term, item.definition)}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </a>
        {/if}
      </dd>
    </div>
  {/each}
</dl>
