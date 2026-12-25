<script lang="ts">
  import { Button, Link, Section } from '@lostgradient/cinder';

  const sizes = ['default', 'display', 'large'] as const;
</script>

<!-- COR-3619: each header size, plain, with actions and at a deeper level. -->
<div class="section-sizes-fixture">
  {#each sizes as size (size)}
    <div data-testid={size}>
      <Section {size} title="Studio hours" description="The next seven days">
        {#snippet actions()}<Button size="sm" variant="secondary">See all</Button>{/snippet}
        <p class="paragraph">Nothing scheduled.</p>
      </Section>
    </div>
    <div data-testid="{size}-nested">
      <Section {size} level={4} title="Evening classes">
        {#snippet actions()}<Link href="/classes" variant="more">All classes</Link>{/snippet}
        <p class="paragraph">Two this week.</p>
      </Section>
    </div>
  {/each}
</div>

<style>
  .section-sizes-fixture {
    display: grid;
    gap: var(--cinder-space-8);
  }

  .paragraph {
    margin: 0;
  }
</style>
