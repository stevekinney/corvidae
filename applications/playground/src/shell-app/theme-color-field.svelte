<script lang="ts">
  /*
   * A color as one control: its text, and a swatch at the end of the field that shows the color
   * and opens its picker. The text is kept exactly as it was typed. Cinder's own ColorField
   * rewrites every value into one sRGB format, which would lose a Display P3 or an out-of-gamut
   * OKLCH color just by leaving the field, so this composes the same parts without that step.
   * A color the picker cannot hold opens its own channels instead of being converted.
   */
  import { ColorPicker, Input } from '@lostgradient/cinder';
  import { tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import ThemeColorChip from './theme-color-chip.svelte';
  import ThemeColorChannels from './theme-color-channels.svelte';
  import { colorFromPicker, pickerBinding } from './theme-color-editing.ts';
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
  const sheet = new MediaQuery('(max-width: 767.98px), (max-height: 600px)');
  let region = $state<HTMLElement | null>(null);

  async function toggle(): Promise<void> {
    open = !open;
    if (!open) return;
    await tick();
    // A sheet is no taller than the picker, so the field goes to its top.
    region?.scrollIntoView({ block: sheet.current ? 'start' : 'nearest' });
  }

  const parsed = $derived(parseColorText(text));
  const binding = $derived(parsed.ok ? pickerBinding(parsed.color) : null);
  const problem = $derived(error ?? (parsed.ok ? undefined : parsed.message));

  /** A picked color stays in the space it was authored in. */
  function picked(value: string): void {
    if (binding?.direct !== true) return;
    const color = colorFromPicker(value, binding.writeSpace);
    if (color !== null) onchange(authoredText(color));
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
    disabled={disabled || !parsed.ok}
    data-testid="color-swatch"
    onclick={() => void toggle()}
  >
    <ThemeColorChip {text} />
  </button>
{/snippet}

{#snippet controls()}
  {#if binding?.direct === true}
    <ColorPicker
      label={`Color picker for ${subject}`}
      labelVisible={false}
      alpha
      format="oklch"
      value={binding.value}
      {disabled}
      onValueCommit={picked}
    />
  {:else if parsed.ok}
    <!-- The picker would convert this color's space, so its own channels edit it. -->
    <div class="channels">
      <ThemeColorChannels
        color={parsed.color}
        {subject}
        idPrefix={id}
        onChange={(color: DtcgColor) => onchange(authoredText(color))}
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
    onValueChange={onchange}
    onkeydown={keydown}
    trailing={swatchButton}
    trailingInteractive
  />
  {#if open}
    <div class="inline-picker" id={`${id}-picker`} data-testid="inline-color-picker">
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
  .channels {
    display: grid;
    gap: 12px;
  }
  .color-field {
    display: grid;
    gap: 12px;
    min-inline-size: 0;
    scroll-margin-block: 12px calc(var(--_theme-actions-height, 0px) + 24px);
  }
  /* The field, the square and both sliders fit the phone's half-height sheet above Apply. */
  .inline-picker {
    max-inline-size: 22rem;
  }
  .inline-picker :global(.cinder-color-picker) {
    inline-size: 100%;
  }
  .inline-picker :global(.cinder-color-picker__gradient) {
    aspect-ratio: 3 / 1;
  }
</style>
