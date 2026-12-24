<script lang="ts">
  /*
   * The color a field's text names, drawn at the end of that field. A line through an empty square
   * says the text is not a color yet. The text beside it carries the meaning, so this is decorative.
   */
  import { authoredText, parseColorText } from './theme-color-model.ts';

  let { text }: { text: string } = $props();
  const parsed = $derived(parseColorText(text));
  /** The color without its opacity: a faint color over the checks alone reads as an empty square. */
  const solid = $derived(parsed.ok ? authoredText({ ...parsed.color, alpha: 1 }) : 'transparent');
</script>

<span
  class="chip"
  class:chip--none={!parsed.ok}
  style:--chip={parsed.ok ? authoredText(parsed.color) : 'transparent'}
  style:--chip-solid={solid}
  aria-hidden="true"
></span>

<style>
  /* A square inset by the same space on three sides of the field's end, as Cinder's ColorField
     draws it. */
  .chip {
    display: block;
    flex: 0 0 auto;
    align-self: stretch;
    box-sizing: border-box;
    inline-size: calc(var(--cinder-control-height-md) - 2px - 2 * var(--cinder-space-1));
    margin-block: var(--cinder-space-1);
    border-radius: var(--cinder-radius-sm);
    /* The color itself on one half, and as see-through as it is on the other. */
    background:
      linear-gradient(135deg, var(--chip-solid) 50%, transparent 50%),
      linear-gradient(var(--chip), var(--chip)),
      repeating-conic-gradient(var(--cinder-checker-tile) 0 25%, var(--cinder-checker-base) 0 50%) 0
        0 / 8px 8px;
    box-shadow: inset 0 0 0 var(--cinder-border-width) var(--cinder-border-contrast);
  }
  .chip--none {
    background: linear-gradient(
      135deg,
      transparent 45%,
      var(--cinder-border) 45% 55%,
      transparent 55%
    );
  }
  @media (forced-colors: active) {
    .chip {
      forced-color-adjust: none;
      border: 1px solid ButtonText;
    }
  }
</style>
