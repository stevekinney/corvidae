<script lang="ts">
  import { Link, Text } from '@lostgradient/cinder';

  const disclosureCase =
    new URLSearchParams(globalThis.location.search).get('case') === 'text-disclosure';
  const reply =
    'Here is where the refund queue stands. Four refunds are waiting for approval: 4455, 4456, 4457 and 4458. Three look routine; 4458 needs a look first because the carrier shows it as delivered. I have not issued anything while you decide.';
</script>

<div
  data-testid="text-container"
  class="text-container-layout padding-block-4 padding-inline-4 background-surface-raised"
>
  <Text variant="h1">Heading 1</Text>
  <Text variant="h2">Heading 2</Text>
  <Text variant="h3">Heading 3</Text>
  <Text variant="h4">Heading 4</Text>
  <Text variant="h5">Heading 5</Text>
  <Text>Body text</Text>
  <Text variant="caption">Caption text</Text>
</div>

<div data-testid="text-themed-container" class="padding-block-4 padding-inline-4 text-muted">
  <Text variant="h2">Themed heading</Text>
  <Text variant="caption">Themed caption</Text>
</div>

{#if disclosureCase}
  <!-- Opt-in case for measuring the disclosure and adjacent action on coarse pointers. -->
  <div data-testid="clamped-text-disclosure" class="clamped-text-disclosure">
    <Text clamp={3}>
      {reply}
      {#snippet actions()}
        <Link data-testid="clamped-text-action" href="#raw" variant="more">Show raw payloads</Link>
      {/snippet}
    </Text>
  </div>
{/if}

<style>
  .text-container-layout {
    color: var(--cinder-accent-text);
  }

  .clamped-text-disclosure {
    max-inline-size: var(--cinder-content-width-prose);
    margin: var(--cinder-space-4);
  }
</style>
