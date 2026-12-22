<script lang="ts" module>
  export const title = "A content area's first use";
  export const description =
    "Under a page header: centred like every empty state, never boxed, the title held to 40 characters and the sentence to 52, the page's own icon, and its actions drawn as buttons with the header's verb. A tab or a section draws the same state.";
</script>

<script lang="ts">
  import { EmptyState } from '@lostgradient/cinder';
  import Target from '@lucide/svelte/icons/target';
</script>

<EmptyState
  headingLevel={2}
  title="No goals yet"
  description="A goal runs an agent on a prompt until a check passes."
  actions={[
    { label: 'New goal', href: '/goals/new' },
    { label: 'Ask an agent', href: '/chats/new' },
  ]}
>
  {#snippet icon()}<Target aria-hidden="true" />{/snippet}
</EmptyState>
