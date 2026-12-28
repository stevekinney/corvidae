<script lang="ts">
  import DescriptionList from './description-list.svelte';
</script>

{#snippet editor()}
  <details>
    <summary>More</summary>
    Inside
  </details>
{/snippet}

<DescriptionList
  items={[{ term: 'Owner', definition: { type: 'editable', value: 'Ada', editor } }]}
/>
