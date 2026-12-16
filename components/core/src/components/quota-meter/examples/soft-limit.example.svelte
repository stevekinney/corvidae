<script lang="ts" module>
  export const title = 'Fair-use guide';
  export const description =
    'A soft limit reads as a guide: under it the bar is calm, past it the bar turns to the warning tone and says how far over, and nothing stops.';
</script>

<script lang="ts">
  import { QuotaMeter } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1.5rem; max-inline-size: 28rem;">
  <QuotaMeter used={7940} limit={10000} limitKind="soft" label="Emails sorted" locale="en-US">
    A fair-use guide, not a wall. Going over never pauses sorting.
  </QuotaMeter>
  <QuotaMeter used={12400} limit={10000} limitKind="soft" label="Emails sorted" locale="en-US">
    Past the guide. Sorting carries on, and nothing extra is charged.
  </QuotaMeter>
  <QuotaMeter used={20} limit={20} label="Calendar suggestions" locale="en-US">
    New suggestions wait in Review until December 1.
  </QuotaMeter>
</div>
