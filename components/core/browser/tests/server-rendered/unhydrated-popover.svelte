<!--
  Popovers for `unhydrated-popover.playwright.ts` (COR-3698). `scenario` picks the page; the server
  render and the hydration take the same one.

  - `pair`: two popovers, one at each end of a row, and a link after them.
  - `anchored`: the same two with `sheetBelow={false}`.
  - `glyph`: a trigger whose words and glyph cover it.
  - `long`: a panel taller than a short screen, one in the middle of the page and one docked.
  - `options`: one that Escape leaves open and one that ignores presses on another element.
  - `modal`: popovers inside a Modal, which only a script opens.
  - `deferred`: a `lazy` popover and one without a `trigger`, which the server leaves out.
  - `open`: one that starts open.
  - `sides`: forms beside triggers in the four corners of the screen.
  - `anchors`: a trigger with an `anchor-name` of its own, and one holding two buttons.
  - `labelled`: one inside a `<label>`, holding words, a link and controls.

  Every popover writes what it reports to `data-reports` on the body.
-->
<script lang="ts">
  import {
    Button,
    ButtonGroup,
    Dropdown,
    DropdownItem,
    DropdownMenu,
    DropdownTrigger,
    Modal,
    Popover,
    Tooltip,
  } from '@lostgradient/cinder';

  type Scenario =
    | 'pair'
    | 'anchored'
    | 'glyph'
    | 'long'
    | 'options'
    | 'modal'
    | 'deferred'
    | 'open'
    | 'sides'
    | 'anchors'
    | 'titled'
    | 'wordy'
    | 'grouped'
    | 'labelled';

  let { scenario = 'pair' }: { scenario?: Scenario } = $props();

  const SIDES = [
    { name: 'Right', placement: 'right', corner: 'top: 1rem; left: 1rem' },
    { name: 'Left', placement: 'left', corner: 'top: 1rem; right: 1rem' },
    { name: 'Right start', placement: 'right-start', corner: 'bottom: 1rem; left: 1rem' },
    // Near the top, where a panel that ends at its trigger's bottom has to be slid down.
    { name: 'Left end', placement: 'left-end', corner: 'top: 1rem; left: 60%' },
  ] as const;
  const FIELDS = ['Name', 'Email', 'Team', 'Role', 'City'];

  let sides = $state(SIDES.map(() => false));
  let starting = $state(true);
  let named = $state(false);
  let split = $state(false);

  let account = $state(false);
  let help = $state(false);
  let glyph = $state(false);
  let long = $state(false);
  let kept = $state(false);
  let ignoring = $state(false);
  let lazy = $state(false);
  let shown = $state(false);
  let elsewhere = $state<HTMLElement | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  let pointed = $state(false);

  const ROWS = Array.from({ length: 20 }, (_, index) => index + 1);

  function report(name: string, open: boolean): void {
    document.body.dataset['reports'] = `${document.body.dataset['reports'] ?? ''}${name}:${open} `;
  }
</script>

{#snippet pair(sheetBelow: string | false)}
  <div style="display: flex; justify-content: space-between; align-items: flex-start">
    <Popover
      bind:open={account}
      label="Account settings"
      arrowVisible
      {sheetBelow}
      onOpenChange={(open) => report('account', open)}
    >
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Account" onclick={() => (account = !account)} />
      {/snippet}
      <p style="margin: 0">Edit your profile or sign out.</p>
      <button type="button">Edit profile</button>
      <button type="button">Sign out</button>
    </Popover>
    <Popover
      bind:open={help}
      label="Help"
      placement="bottom-end"
      focusManagement="preserve"
      {sheetBelow}
      onOpenChange={(open) => report('help', open)}
    >
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Help" onclick={() => (help = !help)} />
      {/snippet}
      <p style="margin: 0">Where to read more.</p>
      <label>Search <input type="search" /></label>
      <button type="button">Read the guide</button>
    </Popover>
  </div>
{/snippet}

{#if scenario === 'pair' || scenario === 'anchored'}
  <h1 style="margin: 0">Project</h1>
  {@render pair(scenario === 'anchored' ? false : '640px')}
  <a href="#after" style="position: fixed; inset-block-start: 45%; inset-inline-start: 45%">
    After the popovers
  </a>
{:else if scenario === 'glyph'}
  <h1 style="margin: 0">Project</h1>
  <Popover bind:open={glyph} label="Filters">
    {#snippet trigger(attributes)}
      <Button {...attributes} onclick={() => (glyph = !glyph)}>
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18M6 12h12M10 18h4" stroke="currentColor" />
        </svg>
        <span>Filters</span>
      </Button>
    {/snippet}
    <button type="button">Newest first</button>
    <button type="button">Oldest first</button>
  </Popover>
{:else if scenario === 'long'}
  <div style="position: fixed; top: 1rem; left: 1rem">
    <Popover bind:open={long} label="Every row" onOpenChange={(open) => report('long', open)}>
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Rows" onclick={() => (long = !long)} />
      {/snippet}
      {#each ROWS as row (row)}
        <div><button type="button">Row {row}</button></div>
      {/each}
    </Popover>
  </div>
{:else if scenario === 'options'}
  <Popover
    bind:open={kept}
    label="Kept"
    closeOnEscape={false}
    sheetBelow={false}
    onOpenChange={(open) => report('kept', open)}
  >
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Kept" onclick={() => (kept = !kept)} />
    {/snippet}
    <button type="button">Inside kept</button>
  </Popover>
  <div style="block-size: 10rem"></div>
  <button type="button" bind:this={elsewhere}>Elsewhere</button>
  <Popover
    bind:open={ignoring}
    label="Ignoring"
    sheetBelow={false}
    outsideClickIgnoreRefs={[() => elsewhere]}
  >
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Ignoring" onclick={() => (ignoring = !ignoring)} />
    {/snippet}
    <button type="button">Inside ignoring</button>
  </Popover>
{:else if scenario === 'modal'}
  <Button label="Open dialog" onclick={() => (shown = true)} />
  <Modal open={shown} onOpenChange={(next) => (shown = next)} title="Settings">
    {@render pair('640px')}
    <div style="block-size: 12rem"></div>
  </Modal>
{:else if scenario === 'open'}
  <Popover bind:open={starting} label="Starts open">
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Starting" onclick={() => (starting = !starting)} />
    {/snippet}
    <button type="button">Inside starting</button>
  </Popover>
{:else if scenario === 'sides'}
  {#each SIDES as { name, placement, corner }, index (name)}
    <div style="position: fixed; {corner}">
      <Popover
        bind:open={() => sides[index]!, (open) => (sides[index] = open)}
        label={name}
        {placement}
        sheetBelow={false}
      >
        {#snippet trigger(attributes)}
          <Button {...attributes} label={name} onclick={() => (sides[index] = !sides[index])} />
        {/snippet}
        {#each FIELDS as field (field)}
          <label style="display: block; inline-size: 18rem">{field} <input /></label>
        {/each}
      </Popover>
    </div>
  {/each}
{:else if scenario === 'anchors'}
  <div style="display: grid; justify-content: center; gap: 12rem; padding-block-start: 4rem">
    <Popover bind:open={named} label="Named">
      {#snippet trigger(attributes)}
        <Button
          {...attributes}
          label="Named"
          style="anchor-name: --a-caller-s-own"
          onclick={() => (named = !named)}
        />
      {/snippet}
      <p style="margin: 0">Beside its button.</p>
    </Popover>
    <Popover bind:open={split} label="Split">
      {#snippet trigger(attributes)}
        <!-- Each in a box of its own, its Tooltip's. -->
        <Tooltip text="Split the view">
          <Button {...attributes} label="Split" onclick={() => (split = !split)} />
        </Tooltip>
        <Tooltip text="More of it"><Button label="More" /></Tooltip>
      {/snippet}
      <p style="margin: 0">Beside the first button.</p>
    </Popover>
  </div>
  <span
    data-badge
    style="position: fixed; position-anchor: --a-caller-s-own; top: anchor(top); left: anchor(right)"
  >
    New
  </span>
{:else if scenario === 'grouped'}
  <!-- Buttons with a `popovertarget` of their own, beside the one that opens the panel. -->
  <Popover bind:open={account} label="Grouped">
    {#snippet trigger(attributes)}
      <ButtonGroup label="Account actions">
        <Button {...attributes} label="Account" onclick={() => (account = !account)} />
        <Dropdown id="grouped-options">
          <DropdownTrigger>Options</DropdownTrigger>
          <DropdownMenu>
            <DropdownItem>Rename</DropdownItem>
          </DropdownMenu>
        </Dropdown>
        <Popover bind:open={help} label="Nested">
          {#snippet trigger(own)}
            <!-- Wrapped, so no rule for a direct child tints it. -->
            <span><Button {...own} label="Nested" onclick={() => (help = !help)} /></span>
          {/snippet}
          <p style="margin: 0">A popover of its own.</p>
        </Popover>
      </ButtonGroup>
    {/snippet}
    <p style="margin: 0">Beside its button.</p>
  </Popover>
{:else if scenario === 'titled' || scenario === 'wordy'}
  <div style="position: fixed; top: 1rem; left: 1rem">
    <Popover
      bind:open={long}
      label={scenario === 'titled'
        ? 'Every row of the quarterly report for the northern region and its people'
        : 'Every row of the report'}
    >
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Rows" onclick={() => (long = !long)} />
      {/snippet}
      {#each ROWS as row (row)}
        <div><button type="button">Row {row}</button></div>
      {/each}
    </Popover>
  </div>
{:else if scenario === 'labelled'}
  <!-- svelte-ignore a11y_label_has_associated_control (the control is in the component) -->
  <label>
    Notice
    <Popover bind:open={shown} label="Notice" onOpenChange={(open) => report('notice', open)}>
      {#snippet trigger(attributes)}
        <Button
          {...attributes}
          label="Notice"
          onclick={() => {
            shown = !shown;
            report('trigger', shown);
          }}
        />
      {/snippet}
      <span>Sent to everyone in the project.</span>
      <a href="#rules">Read the rules</a>
      <button type="button" onclick={() => report('preview', true)}>Preview</button>
      <input type="checkbox" aria-label="Urgent" />
      <input type="text" aria-label="Subject" />
    </Popover>
  </label>
{:else}
  <Popover bind:open={lazy} lazy label="Deferred">
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Deferred" onclick={() => (lazy = !lazy)} />
    {/snippet}
    <p>Drawn only while open.</p>
  </Popover>
  <button type="button" bind:this={anchor} onclick={() => (pointed = !pointed)}>Pointed at</button>
  <Popover bind:open={pointed} triggerRef={anchor} label="Pointed">
    <p>Anchored by reference.</p>
  </Popover>
{/if}
