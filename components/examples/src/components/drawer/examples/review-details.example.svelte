<script lang="ts" module>
  export const title = 'Review details beside a master list';
  export const description =
    'The default surface="inset" suits a region of the page. Use surface="default" for a non-modal detail panel beside a master list. Modal drawers ignore surface. With closeButtonVisible={false}, the custom header supplies the close button, and fitContent keeps the footer next to the short body.';
</script>

<script lang="ts">
  import { Button, Drawer } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<Button label="Review order" onclick={() => (open = true)} />

<Drawer
  bind:open
  title="Order details"
  ariaLabelledby="order-details-title"
  modal={false}
  surface="default"
  closeButtonVisible={false}
  fitContent
>
  {#snippet header()}
    <h2 id="order-details-title">Order details</h2>
    <Button label="Close order details" onclick={() => (open = false)} />
  {/snippet}

  <p>The order is ready to review.</p>

  {#snippet footer()}
    <Button variant="primary" label="Done" onclick={() => (open = false)} />
  {/snippet}
</Drawer>
