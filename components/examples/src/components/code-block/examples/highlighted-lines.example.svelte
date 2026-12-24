<script lang="ts" module>
  export const title = 'Highlighted lines';
  export const description =
    'Lines that matter carry a bar at their start and a tint the width of the code. They are counted from one, as numbers or inclusive start and end pairs.';
</script>

<script lang="ts">
  import { CodeBlock } from '@lostgradient/cinder';

  const code = `export async function load({ params }) {
  const order = await orders.find(params.id);
  if (!order) throw error(404, 'No such order.');

  const refunds = await payments.refundsFor(order.id);
  return { order, refunds };
}`;
</script>

<CodeBlock {code} language="javascript" lineNumbers highlightedLines={[3, [5, 6]]} />
