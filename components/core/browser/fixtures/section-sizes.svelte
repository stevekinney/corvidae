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
    <!-- Bare text and a default Link take no size of their own, so they show what the actions give. -->
    <div data-testid="{size}-text">
      <Section {size} title="Studio hours">
        {#snippet actions()}Updated today{/snippet}
        <p class="paragraph">Nothing scheduled.</p>
      </Section>
    </div>
    <div data-testid="{size}-link">
      <Section {size} title="Studio hours">
        {#snippet actions()}<Link href="/classes">All classes</Link>{/snippet}
        <p class="paragraph">Nothing scheduled.</p>
      </Section>
    </div>
  {/each}
  <!-- A centred header stacks its actions under the description, large or not. -->
  <div data-testid="centred-large">
    <Section size="large" align="center" title="Studio hours">
      {#snippet actions()}<Link href="/classes">All classes</Link>{/snippet}
    </Section>
  </div>
  <!-- A section inside a large one keeps its own size. -->
  <div data-testid="inside-large">
    <Section size="large" title="Studio hours">
      <Section title="Mornings"><p class="paragraph">Two classes.</p></Section>
    </Section>
  </div>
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
