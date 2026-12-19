<script lang="ts">
  import { default as Divider } from '@lostgradient/divider/components/divider/index.ts';
</script>

<div class="example-layout gap-3 padding-block-4 padding-inline-4">
  <span>Section A</span>
  <Divider />
  <span>Section B</span>
</div>

<style>
  .example-layout {
    display: flex;
    flex-direction: column;
  }
</style>
