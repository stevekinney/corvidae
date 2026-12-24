<script lang="ts">
  import { default as Tabs } from '@lostgradient/tabs/components/tabs/index.ts';

  const parameters = new URLSearchParams(globalThis.location.search);
  const flexHeader = parameters.has('flex-header');
  const useDefaultCollapse = parameters.has('default-collapse');
  const headerItems = [
    { value: 'design', label: 'Design review' },
    { value: 'build', label: 'Build status' },
    { value: 'review', label: 'Review queue' },
    { value: 'ship', label: 'Ship' },
  ];

  const tabItems = [
    { value: 'design', label: 'Design' },
    { value: 'build', label: 'Build' },
    { value: 'review', label: 'Review' },
    { value: 'ship', label: 'Ship' },
  ];
</script>

{#if parameters.has('reveal')}
  <!-- Every panel mounted, so the browser has hidden words to find (COR-3464). -->
  <Tabs value="first">
    <Tabs.List label="Parcels">
      <Tabs.Trigger value="first">First</Tabs.Trigger>
      <Tabs.Trigger value="second">Second</Tabs.Trigger>
    </Tabs.List>
    <Tabs.Panel value="first"><p>Two boxes are on the way.</p></Tabs.Panel>
    <Tabs.Panel value="second">
      <p id="reveal-target">The marmalade arrives on Friday.</p>
    </Tabs.Panel>
  </Tabs>
{:else if flexHeader}
  <header class="tabs-flex-header">
    <Tabs value="design" {...useDefaultCollapse ? {} : { collapseOnOverflow: false }}>
      <Tabs.List label="Header workflow stages">
        {#each headerItems as item}
          <Tabs.Trigger value={item.value}>{item.label}</Tabs.Trigger>
        {/each}
      </Tabs.List>
      {#each headerItems as item}
        <Tabs.Panel lazy value={item.value}><p>{item.label} stage.</p></Tabs.Panel>
      {/each}
    </Tabs>
    <span>Signed in as</span>
  </header>
{:else}
  <div class="tabs-focus-fixture gap-8">
    <Tabs value="design" activateOnFocus>
      <Tabs.List label="Workflow stages">
        {#each tabItems as item}
          <Tabs.Trigger value={item.value} disabled={item.value === 'ship'}
            >{item.label}</Tabs.Trigger
          >
        {/each}
      </Tabs.List>
      {#each tabItems as item}
        <Tabs.Panel lazy value={item.value}><p>{item.label} stage.</p></Tabs.Panel>
      {/each}
    </Tabs>

    <Tabs value="design" orientation="vertical" activateOnFocus={false}>
      <Tabs.List label="Workflow stages (vertical)">
        {#each tabItems as item}
          <Tabs.Trigger value={item.value} disabled={item.value === 'ship'}
            >{item.label}</Tabs.Trigger
          >
        {/each}
      </Tabs.List>
      {#each tabItems as item}
        <Tabs.Panel lazy value={item.value}><p>{item.label} stage.</p></Tabs.Panel>
      {/each}
    </Tabs>
  </div>
{/if}

<style>
  .tabs-flex-header {
    display: flex;
    inline-size: min(100%, calc(var(--cinder-space-4) * 48));
    justify-content: space-between;
  }

  .tabs-flex-header > span {
    flex: none;
    inline-size: calc(var(--cinder-space-4) * 12);
  }

  .tabs-focus-fixture {
    display: grid;
    max-inline-size: 36rem;
  }
</style>
