<script lang="ts" module>
  export const title = 'No matches';
  export const description =
    'A query with no matches reads "No matches" and disables the previous and next buttons.';
</script>

<script lang="ts">
  import { FindBar } from '@lostgradient/cinder';
</script>

<FindBar
  value="zebra"
  activeIndex={0}
  matchCount={0}
  onPrevious={() => {}}
  onNext={() => {}}
  onDismiss={() => {}}
/>
