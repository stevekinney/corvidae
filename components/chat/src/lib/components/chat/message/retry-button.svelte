<script lang="ts" module>
  export type RetryButtonProps = {
    /** What the button says, and its accessible name. Default `Retry`. */
    label?: string | undefined;
    /** Draws the retry glyph alone, for a dense row; the label stays its accessible name. */
    iconOnly?: boolean | undefined;
    /** Names what retries when the visible label alone would not, such as the image's name. */
    ariaLabel?: string | undefined;
    class?: string | undefined;
    /** The command this button runs is under way: the button reads busy and ignores presses. */
    loading?: boolean | undefined;
    /** The command changes something, so the button carries `data-changes`, which a host may hold while its server is away. */
    changes?: boolean | undefined;
    onclick: () => void;
  };
</script>

<script lang="ts">
  import { Button, RotateCcw } from '@lostgradient/cinder';

  let {
    label = 'Retry',
    iconOnly = false,
    ariaLabel,
    class: className,
    loading = false,
    changes = false,
    onclick,
  }: RetryButtonProps = $props();
</script>

<!--
  The one recovery control inside the transcript: a small secondary button with the retry glyph
  leading its label. "Ask again" belongs to approvals alone, and a dense row may draw the glyph
  alone.
-->
{#if iconOnly}
  <Button
    type="button"
    {...className === undefined ? {} : { class: className }}
    size="sm"
    variant="ghost"
    quiet
    iconOnly
    {label}
    {loading}
    aria-label={ariaLabel ?? label}
    {onclick}
  >
    <!-- The same control as the composer's attachment Retry: a ghost icon button, one glyph. -->
    <RotateCcw class="cinder-icon-xs" aria-hidden="true" />
  </Button>
{:else}
  <Button
    type="button"
    {...className === undefined ? {} : { class: className }}
    size="sm"
    variant="secondary"
    {label}
    {loading}
    data-changes={changes ? '' : undefined}
    {...ariaLabel === undefined ? {} : { 'aria-label': ariaLabel }}
    {onclick}
  >
    {#snippet leadingIcon()}<RotateCcw aria-hidden="true" />{/snippet}
  </Button>
{/if}
