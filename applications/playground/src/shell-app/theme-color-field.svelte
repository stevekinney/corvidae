<script lang="ts">
  /*
   * A color as one control: its text, and a swatch at the end of the field that shows the color
   * and opens its picker. The text is kept exactly as it was typed. Cinder's own ColorField
   * rewrites every value into one sRGB format, which would lose a Display P3 or an out-of-gamut
   * OKLCH color just by leaving the field, so this composes the same parts without that step.
   * A color the picker cannot hold opens its own channels instead of being converted.
   */
  import { Button, ColorPicker, Input } from '@lostgradient/cinder';
  import { tick, untrack } from 'svelte';
  import { on } from 'svelte/events';

  import ThemeColorChip from './theme-color-chip.svelte';
  import ThemeColorChannels from './theme-color-channels.svelte';
  import { colorFromPicker, keepPickerFocus, pickerBinding } from './theme-color-editing.ts';
  import { useReviewHost } from './theme-editor-actions.svelte';
  import { authoredText, parseColorText, type DtcgColor } from './theme-color-model.ts';
  import { VERBATIM_FIELD } from './theme-token-edit.ts';

  type Props = {
    id: string;
    label: string;
    /** What the color belongs to, which names its picker, for example `shadow.medium layer 1`. */
    subject: string;
    text: string;
    error?: string | undefined;
    disabled: boolean;
    onchange: (text: string) => void;
    onenter: () => void;
  };
  let { id, label, subject, text, error, disabled, onchange, onenter }: Props = $props();

  let open = $state(false);
  /* The picker opens under its field, in the form itself, as in the color editor. A floating panel
     covered the shadow it was changing, and on a phone it ran off the top of the screen. */
  const host = useReviewHost();
  let region = $state<HTMLElement | null>(null);

  async function toggle(): Promise<void> {
    open = !open;
    channelText = null;
    if (!open) return;
    // Half a phone's screen cuts the opacity slider off, and hides the shadow being colored.
    if (host?.inSheet === true) host.workbench.editorSheetDetent = 'large';
    await tick();
    // Measured while the sheet still grows, the field would scroll further than it needs to.
    const growing = region?.closest('dialog')?.getAnimations?.({ subtree: true }) ?? [];
    await Promise.allSettled(growing.map((animation) => animation.finished));
    region?.scrollIntoView({ block: 'nearest' });
  }

  const parsed = $derived(parseColorText(text));
  /* The color the picker shows: the last whole one, while the text is on its way to another. */
  let lastColor: DtcgColor | null = null;
  const color = $derived.by(() => {
    if (parsed.ok) lastColor = parsed.color;
    return lastColor;
  });
  const binding = $derived(color === null ? null : pickerBinding(color));
  /* Editing a channel can bring the color into the picker's range, and the field typed in has to
     stay. It holds for the text that edit wrote, so Reset or another color ends it. */
  let channelText = $state<string | null>(null);
  const byChannel = $derived(channelText !== null && channelText === text);
  let swatch = $state<HTMLButtonElement | null>(null);

  async function usePicker(): Promise<void> {
    channelText = null;
    await tick();
    swatch?.focus();
  }
  const problem = $derived(error ?? (parsed.ok ? undefined : parsed.message));

  /* What the picker last said, and the text written for it. The text is rounded, so handing it
     back as the picker's value would move the handles while a finger is on them. */
  let drawn = $state.raw<{ value: string; text: string } | null>(null);
  const pickerValue = $derived(drawn?.text === text ? drawn.value : (binding?.value ?? ''));
  /** The text a drag started from. */
  let before: { text: string; drawn: typeof drawn } | null = null;

  /** A picked color stays in the space it was authored in. */
  function picked(value: string): void {
    if (binding?.direct !== true) return;
    before ??= { text, drawn };
    const next = colorFromPicker(value, binding.writeSpace);
    if (next === null) return;
    drawn = { value, text: authoredText(next) };
    onchange(drawn.text);
  }

  function released(value: string): void {
    picked(value);
    before = null;
  }

  /** The browser took the drag for a scroll, so the text goes back exactly as it was typed. */
  function canceled(): void {
    if (before === null) return;
    const start = before;
    before = null;
    drawn = start.drawn;
    onchange(start.text);
  }

  /** Counts the pickers a drag was cut off in: a new one takes the place of each. */
  let pickerRound = $state(0);
  function endDrag(): void {
    if (before === null) return;
    before = null;
    drawn = null;
    void keepPickerFocus(region);
    pickerRound += 1;
  }
  // Escape, Reset or Undo changed the text mid-drag, so the rest of that drag is dropped.
  $effect(() => {
    const now = text;
    untrack(() => {
      if (drawn?.text !== now) endDrag();
    });
  });

  function typed(next: string): void {
    channelText = null;
    endDrag();
    onchange(next);
  }

  function keydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    onenter();
  }
</script>

{#snippet swatchButton()}
  <button
    type="button"
    class="swatch"
    aria-label={parsed.ok
      ? `Choose a color for ${subject}, now ${text}`
      : `Choose a color for ${subject}`}
    aria-expanded={open}
    aria-controls={`${id}-picker`}
    disabled={disabled || (!parsed.ok && !open)}
    bind:this={swatch}
    data-testid="color-swatch"
    onclick={() => void toggle()}
  >
    <ThemeColorChip {text} />
  </button>
{/snippet}

{#snippet controls()}
  {#if binding?.direct === true && !byChannel}
    {#key pickerRound}
      <ColorPicker
        label={`Color picker for ${subject}`}
        labelVisible={false}
        alpha
        format="oklch"
        value={pickerValue}
        {disabled}
        onValueChange={picked}
        onValueCommit={released}
      />
    {/key}
  {:else if color !== null}
    <!-- The picker would convert this color's space, so its own channels edit it. -->
    <div class="channels">
      <div class="channels__note">
        {#if binding?.direct === true}
          <Button variant="secondary" size="sm" {disabled} onclick={() => void usePicker()}>
            Use the picker
          </Button>
        {:else}
          <p>The picker can’t hold this color, so edit its channels.</p>
        {/if}
      </div>
      <ThemeColorChannels
        {color}
        {subject}
        idPrefix={id}
        onChange={(next: DtcgColor) => {
          channelText = authoredText(next);
          onchange(channelText);
        }}
      />
    </div>
  {/if}
{/snippet}

<div class="color-field" bind:this={region}>
  <Input
    {id}
    {label}
    {...VERBATIM_FIELD}
    {disabled}
    value={text}
    {...problem === undefined ? {} : { error: problem }}
    onValueChange={typed}
    onkeydown={keydown}
    trailing={swatchButton}
    trailingInteractive
  />
  {#if open}
    <div
      class="inline-picker"
      id={`${id}-picker`}
      data-testid="inline-color-picker"
      {@attach (panel) => on(panel, 'pointercancel', canceled)}
    >
      {@render controls()}
    </div>
  {/if}
</div>

<style>
  /* The color is the control, so the button has no face of its own. */
  .swatch {
    position: relative;
    display: flex;
    flex: 0 0 auto;
    align-self: stretch;
    padding: 0;
    border: 0;
    border-radius: var(--cinder-radius-sm);
    background: transparent;
    cursor: pointer;
    appearance: none;
  }
  /* The drawn square is smaller than a finger or a pointer needs, so its edges reach further. */
  .swatch::after {
    content: '';
    position: absolute;
    inset: -1px -5px;
  }
  .swatch:disabled {
    cursor: not-allowed;
  }
  .swatch:focus-visible {
    outline: var(--cinder-ring-width) solid var(--cinder-ring-color);
    outline-offset: 1px;
  }
  .swatch:not(:disabled):hover > :global(*) {
    box-shadow:
      inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast),
      0 0 0 var(--cinder-border-width) var(--cinder-border-control-hover);
  }
  /* Set in under their note, so they read as the color's own and not as more of the shadow's. */
  .channels {
    display: grid;
    gap: 8px;
    margin-block-end: 4px;
    padding: 4px 12px 12px;
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-inset);
  }
  /* As tall for the button as for the sentence, so the fields hold still when they swap. */
  .channels__note {
    display: flex;
    align-items: center;
    min-block-size: 44px;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .channels__note p {
    margin: 0;
  }
  .color-field {
    display: grid;
    gap: 12px;
    min-inline-size: 0;
    /* The field and its picker share both edges, on a wide tablet editor too. */
    max-inline-size: 24rem;
    scroll-margin-block: 12px calc(var(--_theme-actions-height, 0px) + 24px);
  }
  .inline-picker :global(.cinder-color-picker) {
    inline-size: 100%;
  }
  .inline-picker :global(.cinder-color-picker__gradient) {
    aspect-ratio: 3 / 1;
  }
</style>
