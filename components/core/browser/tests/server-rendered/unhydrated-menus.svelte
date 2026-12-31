<!--
  Menus for `unhydrated-menus.playwright.ts` (COR-3654). `scenario` picks the page; the server render
  and the hydration take the same one.

  - `menus`: one composed from `Dropdown`'s namespace at the start of a row, with icons, a disabled
    item's reason and a labelled group, and one from the named parts at its end, so both inline edges
    are measured. The room above and below lets a menu open either way.
  - `corners` and `long`: a trigger in each corner, edge and the middle, with 7 or 30 items.
  - `widths`: a `sheetBelow` of its own, and none.
  - `legacy`: the `trigger` snippet form, served open, over a footer fixed to the bottom.
  - `wrapped`: a `Dropdown.Menu` inside an element of the page's own.
  - `icons`: a reason and a group's label beside icons of 14, 16 and 20 pixels.
  - `glyph`: a trigger that holds only an icon, a collapsed `Navigation` with its toggle, and a
    `MultiSelect`.
-->
<script lang="ts">
  import {
    Button,
    MultiSelect,
    Navigation,
    NavigationItem,
    Dropdown,
    DropdownGroup,
    DropdownItem,
    DropdownLabel,
    DropdownMenu,
    DropdownTrigger,
  } from '@lostgradient/cinder';

  type Scenario =
    'menus' | 'corners' | 'long' | 'widths' | 'legacy' | 'wrapped' | 'icons' | 'glyph';

  let { scenario = 'menus' }: { scenario?: Scenario } = $props();

  const BLOCK = { t: 'top: 0', m: 'top: calc(50% - 1.25rem)', b: 'bottom: 0' } as const;
  const INLINE = {
    l: 'inset-inline-start: 0',
    m: 'inset-inline-start: calc(50% - 1.5rem)',
    r: 'inset-inline-end: 0',
  } as const;
  const POSITIONS = (['t', 'm', 'b'] as const).flatMap((block) =>
    (['l', 'm', 'r'] as const).map((inline) => ({
      name: `${block}${inline}`,
      style: `position: fixed; ${BLOCK[block]}; ${INLINE[inline]}`,
    })),
  );
  const count = $derived(scenario === 'long' ? 30 : 7);
</script>

{#snippet icon()}
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="6" fill="currentColor" />
  </svg>
{/snippet}

{#if scenario === 'menus'}
  <h1 style="margin: 0 0 6rem">Project settings</h1>

  <div style="display: flex; justify-content: space-between; gap: 0.5rem">
    <Dropdown id="actions">
      <Dropdown.Trigger>Actions</Dropdown.Trigger>
      <Dropdown.Menu>
        <Dropdown.Item>{@render icon()}Edit</Dropdown.Item>
        <Dropdown.Item disabled disabledReason="Only an owner can archive a project.">
          {@render icon()}Archive
        </Dropdown.Item>
        <Dropdown.Item href="#documentation">{@render icon()}Documentation</Dropdown.Item>
        <Dropdown.Item href="#billing" disabled>{@render icon()}Billing</Dropdown.Item>
        <DropdownGroup label="Sort by">
          <DropdownLabel>Sort by</DropdownLabel>
          <DropdownItem itemRole="menuitemradio" checked>{@render icon()}Name</DropdownItem>
          <DropdownItem itemRole="menuitemradio">{@render icon()}Date</DropdownItem>
        </DropdownGroup>
        <Dropdown.Item variant="danger">{@render icon()}Delete</Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>

    <Dropdown id="share" placement="bottom-end">
      <DropdownTrigger>Share</DropdownTrigger>
      <DropdownMenu>
        <DropdownItem>Copy address</DropdownItem>
        <DropdownItem disabled>Embed</DropdownItem>
        <DropdownItem href="#exports">Exports</DropdownItem>
        <DropdownItem href="#printing" disabled>Print</DropdownItem>
        <DropdownItem>Invite people</DropdownItem>
      </DropdownMenu>
    </Dropdown>
  </div>

  <div style="block-size: 24rem"></div>
{:else if scenario === 'corners' || scenario === 'long'}
  {#each POSITIONS as { name, style } (name)}
    <div {style}>
      <Dropdown id={name}>
        <DropdownTrigger>{name}</DropdownTrigger>
        <DropdownMenu>
          {#each { length: count }, index (index)}
            <DropdownItem>Choice number {index + 1}</DropdownItem>
          {/each}
        </DropdownMenu>
      </Dropdown>
    </div>
  {/each}
{:else if scenario === 'widths'}
  <div style="display: flex; justify-content: space-between; margin-block-start: 6rem">
    <Dropdown id="own" sheetBelow="900px">
      <DropdownTrigger>Own width</DropdownTrigger>
      <DropdownMenu>
        <DropdownItem>First</DropdownItem>
        <DropdownItem>Second</DropdownItem>
      </DropdownMenu>
    </Dropdown>
    <Dropdown id="never" sheetBelow={false} placement="bottom-end">
      <DropdownTrigger>Never docks</DropdownTrigger>
      <DropdownMenu>
        <DropdownItem>First</DropdownItem>
        <DropdownItem>Second</DropdownItem>
      </DropdownMenu>
    </Dropdown>
  </div>
{:else if scenario === 'glyph'}
  <div style="margin-block-start: 6rem">
    <Dropdown id="glyph">
      <DropdownTrigger aria-label="Glyph">{@render icon()}</DropdownTrigger>
      <DropdownMenu>
        <DropdownItem>First</DropdownItem>
        <DropdownItem>Second</DropdownItem>
      </DropdownMenu>
    </Dropdown>
  </div>
  <div style="inline-size: 24rem">
    <Navigation label="Site">
      {#snippet menuToggle(attributes)}
        <Button {...attributes} variant="ghost" label="Menu" />
      {/snippet}
      {#snippet items({ variant })}
        <NavigationItem {variant} href="#product">Product</NavigationItem>
      {/snippet}
    </Navigation>
  </div>
  <div style="inline-size: 16rem; margin-block-start: 12rem">
    <MultiSelect
      id="fruit"
      name="fruit"
      label="Fruit"
      items={[
        { id: 'apple', label: 'Apple' },
        { id: 'banana', label: 'Banana' },
      ]}
    />
  </div>
{:else if scenario === 'wrapped'}
  <div style="margin-block-start: 6rem">
    <Dropdown id="wrapped">
      <DropdownTrigger>Wrapped</DropdownTrigger>
      <div>
        <DropdownMenu>
          <DropdownItem>First</DropdownItem>
          <DropdownItem>Second</DropdownItem>
        </DropdownMenu>
      </div>
    </Dropdown>
  </div>
{:else if scenario === 'icons'}
  <div style="display: flex; justify-content: space-between; margin-block-start: 6rem">
    {#each [14, 16, 20] as size (size)}
      {#snippet sized()}
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="currentColor" />
        </svg>
      {/snippet}
      <Dropdown id={`size-${size}`}>
        <DropdownTrigger>{size}px</DropdownTrigger>
        <DropdownMenu>
          <DropdownItem disabled disabledReason="Only an owner can archive a project.">
            {@render sized()}Archive
          </DropdownItem>
          <DropdownGroup label="Sort by">
            <DropdownLabel>Sort by</DropdownLabel>
            <DropdownItem itemRole="menuitemradio" checked>{@render sized()}Name</DropdownItem>
          </DropdownGroup>
        </DropdownMenu>
      </Dropdown>
    {/each}
  </div>
{:else}
  <footer style="position: fixed; inset-block-end: 0; inset-inline: 0; padding: 0.75rem">
    <a href="#footer">Contact</a>
  </footer>
  <div style="margin-block-start: 6rem">
    <Dropdown id="legacy" open>
      {#snippet trigger()}<button type="button">Legacy</button>{/snippet}
      <DropdownItem href="#legacy-link">Open the page</DropdownItem>
      <DropdownItem>Refresh</DropdownItem>
    </Dropdown>
  </div>
{/if}
