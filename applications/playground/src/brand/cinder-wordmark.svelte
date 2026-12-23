<script lang="ts">
  /**
   * "Cinder" in the brand typeface, with the dot of the i in Lost Gradient's cyan. The letters
   * spell the word with a dotless i, so they are hidden from assistive technology: whatever
   * holds the wordmark carries the name.
   */
</script>

<span class="wordmark" aria-hidden="true"
  >C<span class="stem">ı<span class="dot"></span></span>nder</span
>

<style>
  .wordmark {
    display: inline-block;
    font-family: var(--playground-font-brand);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
  }

  .stem {
    position: relative;
    /* Keeps the dot, which is wider than the font's own, off the C. */
    margin-inline-start: 0.04em;
  }

  .dot {
    position: absolute;
    inset-block-start: 0.17em;
    inset-inline-start: 50%;
    inline-size: 0.22em;
    block-size: 0.22em;
    margin-inline-start: -0.11em;
    border-radius: 50%;
    background: #58cef8;
  }

  @media (forced-colors: active) {
    .dot {
      background: CanvasText;
    }
  }
</style>
