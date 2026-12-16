<script lang="ts">
  /**
   * Loads the aggregate stylesheet the playground serves at `/styles/all.css`, so a change to it
   * changes the render of the ordinary components below.
   */
  import '../../../../components/core/src/styles/all.css';

  import { Badge, Button, Card } from '@lostgradient/cinder';
</script>

<div class="all-css-fixture">
  <Card>
    <h2 class="all-css-fixture__title">Order 4471</h2>
    <p class="all-css-fixture__row"><Badge>Shipped</Badge></p>
    <p class="all-css-fixture__row">
      <Button>Track order</Button>
      <Button variant="secondary">Contact support</Button>
    </p>
  </Card>
</div>

<style>
  .all-css-fixture__title {
    margin: 0;
  }

  .all-css-fixture__row {
    display: flex;
    gap: var(--cinder-space-2);
    margin-block: var(--cinder-space-3) 0;
  }
</style>
