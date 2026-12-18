<script lang="ts" module>
  export const title = 'Approaching and past the limit';
  export const description =
    'A quota reads the same at every stage: the label names what is measured, the figure says how much, and the bar and its tone change as usage nears and reaches a hard limit.';
</script>

<script lang="ts">
  import { QuotaMeter } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1.5rem; max-inline-size: 28rem;">
  <QuotaMeter used={42} limit={100} label="Seats in use" locale="en-US" />
  <QuotaMeter used={92} limit={100} label="Seats in use" resetsAt="2026-12-31" locale="en-US">
    Nearly full. Adding a seat past 100 needs a larger plan.
  </QuotaMeter>
  <QuotaMeter used={100} limit={100} label="Seats in use" locale="en-US">
    Full. Invitations wait until a seat is free.
  </QuotaMeter>
  <QuotaMeter used={1284} unlimited label="Messages sent" locale="en-US" />
</div>
