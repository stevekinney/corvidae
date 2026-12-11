<script lang="ts">
  /**
   * The Event field of the hook editor: a searchable picker over every event a hook can listen to,
   * grouped by area, each named in plain words; the raw kind is shown, small and monospaced, only
   * beside two events that would otherwise read the same (R10-23). It matches what a person types
   * against the words, the raw kind, the area, and what the event means. An event the chosen action
   * cannot listen to is listed but cannot be chosen, with the reason beside it. The events chosen are
   * listed under the field as Cinder rows, each with an icon button at its end edge that removes it.
   *
   * A hook that is saved keeps its events: the field then reads them as plain text (Cinder's
   * read-only Select, with a lock) and says they cannot be changed, so a different event is a new
   * hook.
   *
   * A kind a plugin declares (COR-2226) is offered in its plugin's group, under the plugin's title,
   * by its own words with its raw kind beside them (rows R1 and R2). Chosen, and in the saved
   * hook's one line of events, it reads with its plugin's title first, "Weekly reports: digest
   * ready" (rows R3 and R10), so a comma only falls between two events; its raw kind carries, muted, the version the hook
   * is pinned to: the version the Bureau lists while the hook is new, and the pin once it is saved
   * (row R4). Without a plugin kind the field is what it always was (row R7).
   */
  import {
    Alert,
    Button,
    Combobox,
    DataList,
    Select,
    StackedListItem,
    Tooltip,
  } from '@lostgradient/cinder';
  import { Lock, X } from '@lucide/svelte';

  import type { HookActionType, HookEventKind } from '~/src/lib/bureau-hooks.ts';
  import { humanizeName } from '~/src/lib/plugin-presentation.ts';
  import { HOOKS_COPY } from './hook-copy.ts';
  import { EVENTS_MAXIMUM } from './hook-form-state.svelte.ts';
  import {
    eventChoices,
    eventChosenLabel,
    eventKindOf,
    eventMatches,
    eventsChosenLine,
    kindsReadingAlike,
    pluginEventOf,
  } from './hook-presentation.ts';

  interface Props {
    /** Every event kind the Bureau describes. */
    kinds: readonly HookEventKind[];
    /** The action the hook performs, which decides the events that cannot be chosen. */
    action: HookActionType | 'plugin';
    /** The kinds chosen. */
    events: string[];
    /** Whether the hook is saved, so its events are shown and cannot be changed. */
    locked?: boolean;
    /** Why the field cannot be accepted, said beside it. */
    error?: string | undefined;
    /** A webhook address correction that the anchored picker can cover. */
    needsUrlCorrection?: boolean;
    /** A plugin's title by its name; its name in words when the page has none. */
    titleOf?: (plugin: string) => string;
  }

  let {
    kinds,
    action,
    events = $bindable(),
    locked = false,
    error,
    needsUrlCorrection = false,
    titleOf = humanizeName,
  }: Props = $props();

  const copy = HOOKS_COPY.editor.event;

  /** The kinds chosen, without the pins of a saved hook's plugin kinds. */
  const chosenKinds = $derived(new Set(events.map(eventKindOf)));
  const choices = $derived(
    eventChoices(kinds, action, titleOf).filter((choice) => !chosenKinds.has(choice.value)),
  );
  const labelOf = (kind: string): string => eventChosenLabel(kind, titleOf);
  /** The events of a saved hook as one value and one line of words, for the read-only field. */
  const lockedValue = $derived(events.join(','));
  const lockedLabel = $derived(eventsChosenLine(events, titleOf));
  const meanings = $derived(new Map(kinds.map((kind) => [kind.kind, kind.description])));
  /** The events chosen whose words another chosen event shares: these show their raw kind. */
  const alike = $derived(kindsReadingAlike(events, labelOf));
  /** Whether an entry shows its raw kind: a plugin's kind always, another only where it reads alike. */
  const showsKind = (entry: string): boolean =>
    pluginEventOf(entry) !== undefined || alike.has(eventKindOf(entry));
  const lockedKinds = $derived(events.filter(showsKind));
  /** The version an entry is pinned to: its own pin once saved, the one the Bureau lists before. */
  function versionOf(entry: string): string | undefined {
    const plugin = pluginEventOf(entry);
    if (plugin === undefined) return undefined;
    return plugin.version ?? kinds.find((kind) => kind.kind === plugin.kind)?.version;
  }
  /** An entry's raw kind with its pin as text, the tooltip over a chosen row's line two. */
  function kindText(entry: string): string {
    const version = versionOf(entry);
    return version === undefined ? eventKindOf(entry) : `${eventKindOf(entry)}@${version}`;
  }
  /** The picker holds no value: choosing an event adds it to the list and clears the field. */
  let picked = $state('');

  function add(kind: string): void {
    if (kind === '' || chosenKinds.has(kind) || events.length >= EVENTS_MAXIMUM) return;
    events = [...events, kind];
    picked = '';
  }
</script>

{#snippet rawKind(entry: string)}
  {@const version = versionOf(entry)}
  <code class="ib-hook-events__kind" data-event={entry}
    >{eventKindOf(entry)}{#if version !== undefined}<span class="ib-hook-events__version"
        >@{version}</span
      >{/if}</code
  >
{/snippet}

{#snippet chosenRow(kind: string)}
  {@const label = labelOf(kind)}
  {@const removeLabel = copy.remove(label)}
  {#snippet remove()}
    <Tooltip text={removeLabel} describe={false}>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label={removeLabel}
        onclick={() => (events = events.filter((chosen) => chosen !== kind))}
      >
        <X aria-hidden="true" size={16} />
      </Button>
    </Tooltip>
  {/snippet}
  {#if showsKind(kind)}
    <StackedListItem
      lines
      class="ib-hook-events__item"
      data-event={kind}
      tooltip={label}
      metaTooltip={kindText(kind)}
      trailing={remove}
    >
      {#snippet title()}<span class="ib-hook-events__name">{label}</span>{/snippet}
      {#snippet description()}{@render rawKind(kind)}{/snippet}
    </StackedListItem>
  {:else}
    <StackedListItem
      lines
      class="ib-hook-events__item"
      data-event={kind}
      tooltip={label}
      trailing={remove}
    >
      {#snippet title()}<span class="ib-hook-events__name">{label}</span>{/snippet}
    </StackedListItem>
  {/if}
{/snippet}

<div class="ib-hook-events" data-testid="hook-events">
  {#if locked}
    <div class="ib-hook-events__locked" data-testid="hook-event-locked">
      <Select
        id="ib-hook-event"
        label={copy.label}
        description={copy.fixed}
        required
        readonly
        options={[{ value: lockedValue, label: lockedLabel }]}
        value={lockedValue}
      />
      <!-- The kind shows only for a plugin's kind, with its pin, and where two events read alike;
           otherwise the read-only Select and its description already say the event is fixed, and a
           lone lock would belong to nothing. -->
      {#if lockedKinds.length > 0}
        <span class="ib-hook-events__lock">
          {#each lockedKinds as kind (kind)}
            {@render rawKind(kind)}
          {/each}
          <Lock aria-hidden="true" size={14} />
        </span>
      {/if}
    </div>
  {:else}
    {#snippet urlCorrection()}
      <Alert variant="danger">{HOOKS_COPY.editor.webhook.urlPickerCorrection}</Alert>
    {/snippet}
    <Combobox
      id="ib-hook-event"
      label={copy.label}
      description={copy.description}
      placeholder={copy.placeholder}
      required
      {...error === undefined ? {} : { error }}
      {...needsUrlCorrection ? { footer: urlCorrection } : {}}
      options={choices}
      filter={(option, query) => eventMatches(option, query, meanings)}
      bind:value={picked}
      onValueChange={add}
    />
    {#if events.length > 0}
      <h3 class="ib-hook-events__heading">{copy.chosenHeading}</h3>
      <!-- One row per event (B5): its name, its raw kind with its pin under it, and Remove at the
           row's end edge, where it sits on every row at every width. -->
      <DataList items={events} key={(kind) => kind} class="ib-hook-events__list">
        {#snippet children(kind)}
          {@render chosenRow(kind)}
        {/snippet}
      </DataList>
    {/if}
  {/if}
</div>

<style>
  .ib-hook-events {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    min-width: 0;
  }

  .ib-hook-events__locked {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-2) var(--cinder-space-3);
    min-width: 0;
  }

  .ib-hook-events__lock {
    display: inline-flex;
    align-items: center;
    gap: var(--cinder-space-2);
    color: var(--cinder-text-muted);
  }

  .ib-hook-events__heading {
    margin: var(--cinder-space-2) 0 0;
    font-size: var(--cinder-text-sm);
    font-weight: 600;
  }

  .ib-hook-events__kind {
    min-width: 0;
    color: var(--cinder-text-muted);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    overflow-wrap: anywhere;
  }

  /* The pin reads quieter than the kind it pins (row R4). */
  .ib-hook-events__version {
    color: var(--cinder-text-subtle, var(--cinder-text-muted));
  }
</style>
