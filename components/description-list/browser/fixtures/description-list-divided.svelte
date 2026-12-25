<script lang="ts">
  import { default as DescriptionList } from '@lostgradient/description-list/components/description-list/index.ts';
  import {
    type DescriptionListItem,
    type DescriptionListProps,
  } from '@lostgradient/description-list/components/description-list/index.ts';

  const items: DescriptionListItem[] = [
    { term: 'Verified', definition: 'A curator confirmed it against the source that day.' },
    { term: 'Checked', definition: 'Software read the source again and nothing had changed.' },
    { term: 'Stale', definition: 'Nobody has confirmed it in a while.' },
  ];

  const lists: { testId: string; props: Omit<DescriptionListProps, 'items'> }[] = [
    { testId: 'default', props: {} },
    { testId: 'striped', props: { variant: 'striped' } },
    { testId: 'two-column', props: { variant: 'two-column' } },
    { testId: 'fields', props: { variant: 'fields' } },
    { testId: 'framed', props: { variant: 'fields', framed: true } },
    { testId: 'facts', props: { variant: 'facts' } },
    { testId: 'grid', props: { variant: 'grid' } },
    { testId: 'narrow', props: { variant: 'narrow' } },
  ];
</script>

<!-- COR-3600: each variant with its lines and with `divided={false}`, narrow enough that a framed
     group takes its edge. -->
<div class="description-list-divided-fixture">
  {#each lists as { testId, props } (testId)}
    <section>
      <h2>{testId}</h2>
      <div data-testid="{testId}-divided">
        <DescriptionList {items} {...props} />
      </div>
      <h2>{testId}, divided false</h2>
      <div data-testid="{testId}-undivided">
        <DescriptionList {items} {...props} divided={false} />
      </div>
    </section>
  {/each}
</div>

<!-- A `framed` group wider than 700px, which takes the tint and no edge of its own. -->
<div class="description-list-divided-wide" data-testid="framed-wide-undivided">
  <DescriptionList {items} variant="fields" framed divided={false} />
</div>

<style>
  .description-list-divided-fixture {
    display: grid;
    gap: var(--cinder-space-8);
    max-inline-size: calc(var(--cinder-space-24) * 6);
    padding-inline: var(--cinder-space-4);
  }

  .description-list-divided-wide {
    inline-size: calc(var(--cinder-space-24) * 8);
    margin-block-start: var(--cinder-space-8);
    padding-inline: var(--cinder-space-4);
  }
</style>
