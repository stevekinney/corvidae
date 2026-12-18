<script lang="ts" module>
  export const title = 'Divider with a label';
  export const description = 'A text label centred in the line, for a date or section break.';
</script>

<script lang="ts">
  import { Divider } from '@lostgradient/cinder';
</script>

<div
  style="display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <span>Ada: Did the build go out?</span>
  <span>Grace: Yes, a few minutes ago.</span>
  <Divider>
    {#snippet children()}Today{/snippet}
  </Divider>
  <span>Ada: Great, thanks.</span>
  <span>Grace: Anytime.</span>
</div>
