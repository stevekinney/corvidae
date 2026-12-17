<script lang="ts">
  /**
   * Renders `highlightJson()` markup with the optional consumer stylesheet, so a change to
   * `@lostgradient/cinder/styles/json-highlight.css` changes the render.
   */
  import '@lostgradient/cinder/styles/json-highlight.css';

  import { highlightJson } from '../../../../components/foundation/src/utilities/json-highlight.ts';

  const payload = JSON.stringify(
    {
      orderId: 4471,
      customer: 'Ada Lovelace',
      expedited: true,
      coupon: null,
      items: [
        { sku: 'A-100', quantity: 2, price: 12.5 },
        { sku: 'B-200', quantity: 1, price: 40 },
      ],
    },
    null,
    2,
  );
</script>

<pre class="json-highlight-fixture">{@html highlightJson(payload)}</pre>

<style>
  .json-highlight-fixture {
    margin: 0;
    padding: var(--cinder-space-4);
    overflow: auto;
    background: var(--cinder-surface);
    border-radius: var(--cinder-radius-md);
  }
</style>
