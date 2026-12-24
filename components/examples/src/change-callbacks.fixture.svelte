<script lang="ts">
  import {
    Accordion,
    AlertDialog,
    ChoiceGrid,
    CommandItem,
    CommandMenu,
    CommandPalette,
    ConfirmDialog,
    DataTable,
    Drawer,
    Dropdown,
    InlineConfirm,
    Modal,
    MultiSelect,
    NavigationBar,
    Pagination,
    Popover,
    RadioGroup,
    Sidebar,
    SideNavigation,
    SideNavigationGroup,
    SideNavigationItem,
    SpeedDial,
    StackedListItem,
    TableOfContents,
    Text,
    Textarea,
    ToolCallPanel,
    ToolCallRail,
    ToolPicker,
    Tree,
  } from '@lostgradient/cinder';

  import type { ChangeCallbackCase } from './change-callbacks.test.ts';

  // One prop per kind of bindable value. A case sets the one its component binds.
  let {
    component,
    report,
    flag = $bindable(false),
    ids = $bindable([]),
    text = $bindable(''),
    page = $bindable(1),
  }: {
    component: ChangeCallbackCase['component'];
    report: (value: unknown) => void;
    flag?: boolean;
    ids?: string[];
    text?: string;
    page?: number;
  } = $props();

  let field: HTMLInputElement | null = $state(null);
  const choices = [
    { id: 'a', label: 'Apple' },
    { id: 'b', label: 'Banana' },
  ];
  const tools = choices.map(({ id, label }) => ({ value: id, label, group: 'Fruit' }));
</script>

<!-- The bound values, so a test can wait for a form reset to reach them. -->
<span hidden data-testid="bound" data-ids={ids.join(' ')} data-text={text}></span>

{#if component === 'Modal'}
  <Modal bind:open={flag} title="Title" onOpenChange={report}>Body</Modal>
{:else if component === 'Drawer'}
  <Drawer bind:open={flag} title="Title" onOpenChange={report}>Body</Drawer>
{:else if component === 'Drawer (non-modal)'}
  <Drawer bind:open={flag} title="Title" modal={false} onOpenChange={report}>Body</Drawer>
{:else if component === 'Popover'}
  <Popover bind:open={flag} label="Details" sheetBelow={false} onOpenChange={report}>
    {#snippet trigger()}<button type="button">Trigger</button>{/snippet}
    Body
  </Popover>
{:else if component === 'Dropdown'}
  <Dropdown bind:open={flag} onOpenChange={report}>
    {#snippet trigger()}<button type="button">Trigger</button>{/snippet}
    Body
  </Dropdown>
{:else if component === 'SpeedDial'}
  <SpeedDial bind:open={flag} onOpenChange={report}>
    {#snippet trigger()}+{/snippet}
    <SpeedDial.Action label="Create">
      {#snippet icon()}+{/snippet}
    </SpeedDial.Action>
  </SpeedDial>
{:else if component === 'CommandPalette'}
  <CommandPalette bind:open={flag} closeButtonVisible onOpenChange={report}>
    {#snippet items()}<CommandItem value="a" onSelect={() => {}}>Apple</CommandItem>{/snippet}
  </CommandPalette>
{:else if component === 'CommandMenu'}
  <input bind:this={field} aria-label="Command" />
  <CommandMenu bind:open={flag} anchor={field} onOpenChange={report}>
    {#snippet items()}<CommandItem value="a" selectionMode="parent">Apple</CommandItem>{/snippet}
  </CommandMenu>
{:else if component === 'AlertDialog'}
  <AlertDialog
    bind:open={flag}
    title="Title"
    description="Description"
    onAcknowledge={() => {}}
    onOpenChange={report}
  />
{:else if component === 'ConfirmDialog'}
  <ConfirmDialog
    bind:open={flag}
    title="Title"
    confirmLabel="Delete"
    onConfirm={() => {}}
    onOpenChange={report}
  />
{:else if component === 'InlineConfirm'}
  <InlineConfirm bind:open={flag} prompt="Delete it?" confirmLabel="Delete" onOpenChange={report} />
{:else if component === 'ToolPicker open'}
  <ToolPicker bind:open={flag} items={tools} onOpenChange={report} />
{:else if component === 'ToolPicker selected'}
  <ToolPicker open bind:selected={ids} items={tools} onSelectedChange={report} />
{:else if component === 'ToolCallRail'}
  <ToolCallRail
    bind:open={flag}
    calls={['a', 'b', 'c'].map((id) => ({ id, name: id, status: 'done' as const }))}
    onOpenChange={report}
  />
{:else if component === 'ToolCallPanel'}
  <ToolCallPanel bind:open={flag} name="Send email" status="done" onOpenChange={report} />
{:else if component === 'NavigationBar'}
  <NavigationBar bind:mobileMenuOpen={flag} onMobileMenuOpenChange={report}>
    {#snippet menuToggle(attributes)}<button {...attributes}>Menu</button>{/snippet}
    {#snippet items()}Items{/snippet}
  </NavigationBar>
{:else if component === 'RadioGroup'}
  <RadioGroup name="fruit" label="Fruit" bind:value={text} onValueChange={report}>
    <RadioGroup.Option id="a" value="a" label="Apple" />
    <RadioGroup.Option id="b" value="b" label="Banana" />
  </RadioGroup>
{:else if component === 'ChoiceGrid'}
  <ChoiceGrid ariaLabel="Fruit" bind:value={text} onValueChange={report}>
    <ChoiceGrid.Item value="a">Apple</ChoiceGrid.Item>
    <ChoiceGrid.Item value="b">Banana</ChoiceGrid.Item>
  </ChoiceGrid>
{:else if component === 'ChoiceGrid multiple'}
  <ChoiceGrid ariaLabel="Fruit" multiple bind:values={ids} onValuesChange={report}>
    <ChoiceGrid.Item value="a">Apple</ChoiceGrid.Item>
    <ChoiceGrid.Item value="b">Banana</ChoiceGrid.Item>
  </ChoiceGrid>
{:else if component === 'MultiSelect'}
  <form>
    <MultiSelect
      id="fruit"
      label="Fruit"
      items={choices}
      bind:selectedIds={ids}
      onSelectedIdsChange={report}
    />
  </form>
{:else if component === 'Accordion'}
  <Accordion bind:expandedIds={ids} onExpandedIdsChange={report}>
    <Accordion.Item id="a" title="Apple">Body</Accordion.Item>
    <Accordion.Item id="b" title="Banana">Body</Accordion.Item>
  </Accordion>
{:else if component === 'Tree selected'}
  <Tree
    aria-label="Fruit"
    selectionMode="single"
    bind:selectedIds={ids}
    onSelectedIdsChange={report}
  >
    <Tree.Item id="a" label="Apple" />
    <Tree.Item id="b" label="Banana" />
  </Tree>
{:else if component === 'Tree expanded'}
  <Tree aria-label="Fruit" bind:expandedIds={ids} onExpandedIdsChange={report}>
    <Tree.Item id="a" label="Apple" branch><Tree.Item id="a1" label="Gala" /></Tree.Item>
    <Tree.Item id="b" label="Banana" branch><Tree.Item id="b1" label="Lady Finger" /></Tree.Item>
  </Tree>
{:else if component === 'DataTable'}
  <form>
    <DataTable
      caption="Fruit"
      columns={[{ key: 'label', label: 'Name' }]}
      rows={choices}
      selectable="multiple"
      bind:selectedRowIds={ids}
      onSelectedRowIdsChange={report}
    />
  </form>
{:else if component === 'Pagination'}
  <Pagination bind:currentPage={page} totalPages={3} onCurrentPageChange={report} />
{:else if component === 'Textarea'}
  <form>
    <Textarea id="notes" label="Notes" bind:value={text} onValueChange={report} />
  </form>
{:else if component === 'SideNavigationGroup'}
  <SideNavigation ariaLabel="Sections">
    <SideNavigationGroup label="Apple" bind:expanded={flag} onExpandedChange={report}>
      <SideNavigationItem href="#a">Gala</SideNavigationItem>
    </SideNavigationGroup>
  </SideNavigation>
{:else if component === 'Sidebar'}
  <Sidebar bind:collapsed={flag} onCollapsedChange={report}>
    {#snippet navigation()}
      <SideNavigation ariaLabel="Sections">
        <SideNavigationGroup label="Apple">
          <SideNavigationItem href="#a">Gala</SideNavigationItem>
        </SideNavigationGroup>
      </SideNavigation>
    {/snippet}
  </Sidebar>
{:else if component === 'StackedListItem'}
  <ul>
    <StackedListItem bind:expanded={flag} onExpandedChange={report}>
      {#snippet title()}Apple{/snippet}
      {#snippet details()}Details{/snippet}
    </StackedListItem>
  </ul>
{:else if component === 'Text'}
  <Text clamp={2} bind:expanded={flag} onExpandedChange={report}>A long note.</Text>
{:else if component === 'TableOfContents'}
  <TableOfContents
    collapsible
    bind:open={flag}
    onOpenChange={report}
    items={[{ id: 'a', label: 'Apple' }]}
  />
{/if}
