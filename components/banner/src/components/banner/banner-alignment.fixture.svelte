<script lang="ts">
  import { Button } from '@lostgradient/button/components/button/index.ts';
  import { Banner } from './index.ts';

  // A fixed age, so the generated copy does not change between runs.
  const loadedAt = new Date('2026-01-01T12:00:00Z');
</script>

{#snippet tryAgain()}
  <Button variant="secondary" size="sm" label="Try again" />
{/snippet}

<div class="banner-alignment">
  <div data-testid="unreachable">
    <Banner
      preset="unreachable"
      dataUpdatedAt={loadedAt}
      timeZone="UTC"
      retryInSeconds={4}
      attempt={3}
      onRetry={() => {}}
    />
  </div>
  <div data-testid="offline">
    <Banner preset="offline" dataUpdatedAt={loadedAt} timeZone="UTC" />
  </div>
  <div data-testid="success">
    <Banner variant="success">Saved.</Banner>
  </div>
  <!-- A message of one line beside an action: its capitals sit on the action's centre. -->
  <div data-testid="one-line">
    <Banner variant="warning" actions={tryAgain}>You're offline.</Banner>
  </div>
  <!-- A message of two lines beside an action: the action stays centred on the row. -->
  <div data-testid="two-line">
    <Banner variant="warning" actions={tryAgain}>
      You're offline. Showing what loaded a few minutes ago. Changes are off until you're back, and
      anything you started in this window will wait here until the connection returns and the app
      can send it. Retrying in 8 s.
    </Banner>
  </div>
</div>

<style>
  .banner-alignment {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }
</style>
