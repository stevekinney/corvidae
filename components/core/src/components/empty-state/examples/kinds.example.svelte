<script lang="ts" module>
  export const title = 'Every kind';
  export const description =
    'Why a view is empty sets the disc: first use is accent with a primary button, filtered is neutral with a secondary Clear filters, done is green with a secondary button, blocked is amber and always offers the way out, not-found is neutral and disabled is neutral with a plug, for content a setting you chose holds back.';
</script>

<script lang="ts">
  import { Button, EmptyState, Text } from '@lostgradient/cinder';
  import Play from '@lucide/svelte/icons/play';

  let cleared = $state(0);
</script>

<div style="display: grid; gap: 1.5rem;">
  <EmptyState
    kind="first-use"
    title="No runs yet"
    description="Start a workflow to see its runs here."
  >
    {#snippet icon()}
      <Play />
    {/snippet}
    {#snippet action()}
      <Button variant="primary" label="Start a run" />
    {/snippet}
  </EmptyState>
  <EmptyState
    kind="filtered"
    title="No runs match these filters"
    description="Model switcher has no runs. Try another agent."
    onClearFilters={() => (cleared += 1)}
  />
  <div style="text-align: center; color: var(--cinder-text-muted);">
    <Text variant="caption">Filters cleared {cleared} times.</Text>
  </div>
  <EmptyState
    kind="done"
    title="All caught up"
    description="Nothing is waiting on you. When an agent asks for approval, it shows up here."
    actions={[{ label: 'See past decisions', href: '#past-decisions', variant: 'secondary' }]}
  />
  <EmptyState
    kind="blocked"
    title="Connect a model provider"
    description="Model agents can’t answer until one is connected."
    actions={[{ label: 'Connect a provider', href: '#providers' }]}
  />
  <EmptyState
    kind="disabled"
    title="2 agents are unavailable"
    description="Their plugin, Demo, is disabled. Enable it and restart to chat with them."
    actions={[{ label: 'Open plugin settings', href: '#plugins', variant: 'secondary' }]}
  />
  <EmptyState
    kind="not-found"
    title="This run doesn’t exist"
    description="It may have been deleted. The address might also be mistyped."
    actions={[{ label: 'Back to runs', href: '#runs', variant: 'secondary' }]}
  />
</div>
