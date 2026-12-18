<script lang="ts" module>
  export const title = 'Content held under a bar';
  export const description =
    'A single bar sizes to the hidden, inert holds snippet. A custom group adds no gap between its children, so the inner layout sets the spacing.';
</script>

<script lang="ts">
  import { Skeleton, Stack, Text } from '@lostgradient/cinder';
</script>

<Skeleton>
  <Stack gap="var(--cinder-space-3)">
    <Skeleton>
      {#snippet holds()}
        <Text variant="caption">Waiting for the next delivery attempt.</Text>
      {/snippet}
    </Skeleton>
    <Skeleton width="8rem" />
  </Stack>
</Skeleton>
