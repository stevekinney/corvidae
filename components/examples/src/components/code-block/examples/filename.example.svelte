<script lang="ts" module>
  export const title = 'Filename';
  export const description =
    'The name of the file sits in a header with the language and Copy. A name too wide for the header is shortened in the middle, so its last segment stays visible.';
</script>

<script lang="ts">
  import { CodeBlock } from '@lostgradient/cinder';

  const code = `export function total(prices: readonly number[]): number {
  return prices.reduce((sum, price) => sum + price, 0);
}`;
</script>

<CodeBlock
  {code}
  filename="applications/storefront/src/lib/checkout/pricing/totals.ts"
  language="typescript"
  copyable
/>
