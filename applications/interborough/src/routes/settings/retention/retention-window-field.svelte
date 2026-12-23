<script lang="ts">
  /**
   * The control of a retention row (board PageSettingsSections, "Data and retention"): a choice
   * between Keep forever and Delete after, and, once it is Delete after, the days in a field. The
   * row saves when the choice changes to Keep forever, and when focus leaves the control with a
   * number of days in it. Choosing Delete after only opens the field, so a click never starts
   * deleting records: nothing is saved until the person has typed a number of days.
   *
   * The draft is the Bureau's own value: `'forever'` or `{ olderThan }` in milliseconds, or, for a
   * window with no `'forever'` that keeps its records while unset (`retention.logs`), nothing at all
   * for Keep forever. A window that deletes while unset is drawn with the days field alone (a choice
   * of one is no choice), so its row never saves nothing.
   */
  import { NumberInput, Segment, SegmentedControl } from '@lostgradient/cinder';

  import { DATA_RETENTION_COPY } from '~/src/application/copy/settings.ts';
  import {
    retentionChoiceOf,
    retentionDaysOf,
    retentionWindowOfDays,
    type RetentionChoice,
  } from './retention-window.ts';

  interface Props {
    /** The row's element id, used by the days field and as the base of the choice's id. */
    id: string;
    /** The row's name, which the choice and the field are named for. */
    name: string;
    /** The window the row holds now. */
    value: unknown;
    /** What Keep forever stores: `'forever'`, or nothing for a window the Bureau has no `'forever'` for. */
    forever: 'forever' | undefined;
    /**
     * Whether Keep forever is offered. A window whose unset value is a finite default has no way to
     * keep for ever, so its row offers only Delete after.
     */
    keepForeverOffered?: boolean;
    /** Whether the controls cannot be changed, such as when the deployment locked the setting. */
    disabled?: boolean;
    /** Whether the value is one the row will not save, which marks the days field. */
    invalid?: boolean;
    /** Called with the window the person chose or typed. */
    onChange: (next: unknown) => void;
    /** Called when the value is ready to save. */
    onLeave: () => void;
  }

  let {
    id,
    name,
    value,
    forever,
    keepForeverOffered = true,
    disabled = false,
    invalid = false,
    onChange,
    onLeave,
  }: Props = $props();

  /** Delete after was chosen but no number of days has been typed yet. */
  let pendingAfter = $state(false);
  /** What the days field holds while it is being typed in; `undefined` when it follows the value. */
  let typing = $state<number | null | undefined>(undefined);
  let field = $state<HTMLElement | undefined>(undefined);

  const choice = $derived<RetentionChoice>(
    !keepForeverOffered || pendingAfter ? 'after' : retentionChoiceOf(value),
  );
  const shown = $derived(typing !== undefined ? typing : (retentionDaysOf(value) ?? null));

  function choose(next: string): void {
    if (next === 'forever') {
      // A row that offers no Keep forever never clears its window: clearing would put back a
      // window that deletes, so the choice cannot stand for keeping.
      if (!keepForeverOffered) return;
      pendingAfter = false;
      typing = undefined;
      onChange(forever);
      onLeave();
      return;
    }
    if (retentionChoiceOf(value) === 'after') return;
    pendingAfter = true;
    // The field opens empty: focus goes to it, so the number is the next thing typed.
    queueMicrotask(() => field?.querySelector('input')?.focus());
  }

  function type(next: number | null): void {
    typing = next;
    // A cleared field is not a window yet: the value stays, and the field is put back when it is left.
    if (next === null) return;
    pendingAfter = false;
    onChange(retentionWindowOfDays(next));
  }

  /** Saves when focus leaves the whole control, not when it moves between its two parts. */
  function leaveControl(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget instanceof Node) {
      if (event.currentTarget.contains(next)) return;
    }
    typing = undefined;
    // A choice of Delete after with no days typed is abandoned: the row is as it was.
    if (retentionChoiceOf(value) !== 'after') pendingAfter = false;
    onLeave();
  }
</script>

<div class="ib-retention-field" onfocusout={leaveControl} data-choice={choice}>
  <!-- One segment is not a choice: a row that offers no Keep forever draws the days field alone. -->
  {#if keepForeverOffered}
    <SegmentedControl
      id={`${id}-choice`}
      label={DATA_RETENTION_COPY.retention.choiceLabel(name)}
      labelVisible={false}
      value={choice}
      fullWidth
      {disabled}
      onValueChange={choose}
    >
      <Segment value="forever">{DATA_RETENTION_COPY.retention.keepForever}</Segment>
      <Segment value="after">{DATA_RETENTION_COPY.retention.deleteAfter}</Segment>
    </SegmentedControl>
  {/if}
  {#if choice === 'after'}
    <div class="ib-retention-field__days" bind:this={field}>
      <NumberInput
        {id}
        class="ib-retention-field__number"
        aria-label={DATA_RETENTION_COPY.retention.daysLabel(name)}
        value={shown}
        {disabled}
        aria-invalid={invalid}
        adornment={shown === 1
          ? DATA_RETENTION_COPY.retention.day
          : DATA_RETENTION_COPY.retention.days}
        onValueChange={type}
      />
    </div>
  {/if}
</div>

<style>
  /* One column for every row: the choice and the days field under it take the column's whole width,
     so every row's controls share a left and a right edge, and the right edge is the card's inner
     edge. The cap keeps a stacked row on a phone at the same width, start-aligned. */
  .ib-retention-field {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    align-items: stretch;
    inline-size: 100%;
    max-inline-size: 16rem;
    min-inline-size: 0;
  }

  .ib-retention-field__days {
    /* The segmented control's width, so the stepper shares both its edges. */
    inline-size: 100%;
    min-inline-size: 0;
  }

  /* A number field caps itself at a number's width, 32px short of the choice above it. */
  .ib-retention-field__days > :global(.ib-retention-field__number) {
    max-inline-size: none;
  }
</style>
