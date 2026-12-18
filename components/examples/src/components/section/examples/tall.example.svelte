<script lang="ts" module>
  export const title = 'A tall section keeps every child';
  export const description =
    'The content is a block, so children that clip their overflow are never squeezed inside a flex or scroll parent.';
</script>

<script lang="ts">
  import { ScrollArea, Section } from '@lostgradient/cinder';
</script>

<!-- A ScrollArea, not a bare overflow box, so the scrollbar and the fade at its edge show that the list goes on. -->
<ScrollArea label="Tonight's stops" maxHeight="12rem">
  <Section title="Tonight">
    {#each [1, 2, 3, 4, 5, 6] as number (number)}
      <p style="margin: 0; padding: var(--cinder-space-2) 0; overflow: hidden;">Stop {number}</p>
    {/each}
  </Section>
</ScrollArea>
