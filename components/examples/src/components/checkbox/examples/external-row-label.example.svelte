<script lang="ts" module>
  export const title = 'External row label';
  export const description = 'A control-only checkbox associated with a rich row label.';
</script>

<script lang="ts">
  import { Badge, Checkbox } from '@lostgradient/cinder';

  let selected = $state(false);
</script>

<div
  style="display: grid; grid-template-columns: auto 1fr; align-items: start; gap: var(--cinder-space-1-5); max-inline-size: 26rem;"
>
  <Checkbox id="repository-main" class="repository-checkbox" bind:checked={selected} />
  <label
    for="repository-main"
    style="display: grid; gap: var(--cinder-space-0-5); cursor: pointer;"
  >
    <span style="display: flex; align-items: center; gap: var(--cinder-space-2);">
      <span style="font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);">
        lostgradient/cinder
      </span>
      <Badge appearance="outlined">Public</Badge>
    </span>
    <span style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">
      Component library
    </span>
  </label>
</div>
