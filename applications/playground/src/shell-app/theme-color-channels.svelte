<script lang="ts">
  /*
   * The numeric channel controls of the color editor (COR-263): one labeled field per channel
   * of the authored color space, plus alpha. They edit the same authored value the text field
   * and the picker edit, in the space the color is authored in. They are plain fields: the four
   * channels are one value, so the editor's Reset and its Shipped line speak for the whole color,
   * and no channel carries a reset or a changed marker of its own that would make the rows
   * uneven. Fields are plain text with decimal input mode: a number input would snap or clamp,
   * and a channel beyond 0–1 is a legitimate wide-gamut value, not an error.
   */
  import { Input } from '@lostgradient/cinder';

  import {
    colorAlpha,
    spaceDefinition,
    withAlpha,
    withChannel,
    type DtcgColor,
  } from './theme-color-model.ts';
  import { VERBATIM_FIELD } from './theme-token-edit.ts';

  type Props = {
    color: DtcgColor;
    /** Names every field: the token path and the context. */
    subject: string;
    idPrefix: string;
    onChange: (color: DtcgColor) => void;
  };
  let { color, subject, idPrefix, onChange }: Props = $props();

  const definition = $derived(spaceDefinition(color.colorSpace));
  // Text the user is typing, kept until it parses to the committed number so "0." survives.
  let typed = $state<Record<string, string>>({});

  function shownText(key: string, value: number | 'none' | undefined): string {
    const draft = typed[key];
    if (draft !== undefined && Number(draft) === value) return draft;
    // Four decimals are more than an eye can tell apart; `none` is shown as written.
    if (value === undefined || value === 'none') return value ?? '';
    return String(Math.round(value * 1e4) / 1e4);
  }

  function edit(key: string, text: string, apply: (value: number) => void): void {
    typed = { ...typed, [key]: text };
    const value = Number(text);
    if (text.trim() !== '' && Number.isFinite(value)) apply(value);
  }
</script>

{#if definition !== undefined}
  <div class="channels-frame">
    <div class="channels" role="group" aria-label={`Channels of ${subject}`}>
      {#each definition.channels as channel, position (channel.key)}
        {@const index = position as 0 | 1 | 2}
        <Input
          id={`${idPrefix}-${channel.key}-input`}
          label={channel.label}
          aria-label={`${channel.label} of ${subject}`}
          inputmode="decimal"
          {...VERBATIM_FIELD}
          value={shownText(channel.key, color.components[index])}
          onValueChange={(text) =>
            edit(channel.key, text, (value) => onChange(withChannel(color, index, value)))}
        />
      {/each}
      <Input
        id={`${idPrefix}-alpha-input`}
        label="Alpha"
        aria-label={`Alpha of ${subject}`}
        inputmode="decimal"
        {...VERBATIM_FIELD}
        value={shownText('alpha', colorAlpha(color))}
        onValueChange={(text) =>
          edit('alpha', text, (value) =>
            onChange(withAlpha(color, Math.min(1, Math.max(0, value)))),
          )}
      />
    </div>
  </div>
{/if}

<style>
  /* Four fields go four, two or one to a row, never three and a lone one. */
  .channels-frame {
    container: channels / inline-size;
  }
  .channels {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    gap: 12px 8px;
  }
  @container channels (min-width: 17rem) {
    .channels {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @container channels (min-width: 38rem) {
    .channels {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
</style>
