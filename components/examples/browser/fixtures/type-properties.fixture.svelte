<script lang="ts">
  import {
    Alert,
    Button,
    ButtonGroup,
    DatePicker,
    MultiSelect,
    Callout,
    Checkbox,
    Collapsible,
    ColorField,
    Combobox,
    DateRangeField,
    DurationField,
    FormField,
    Input,
    Modal,
    NumberInput,
    PageHeader,
    PhoneInput,
    SearchField,
    Segment,
    SegmentedControl,
    Select,
    SettingRow,
    ShortcutField,
    Textarea,
    TimeField,
    Tooltip,
  } from '@lostgradient/cinder';

  // COR-3692: every part the eight type properties reach. The spec sets the values through the
  // page, before the components mount.
  const sizes = ['sm', 'md', 'lg'] as const;
  const units = [{ value: 'ms' }, { value: 'seconds' }];
  // Drawn only when asked for, so no recorded line and no capture holds them.
  const joinedCases = new URLSearchParams(globalThis.location.search).has('joined');
  let modalOpen = $state(false);
  let opener = $state<HTMLElement | null>(null);
</script>

{#snippet segments()}
  <Segment value="alpha">Alpha</Segment>
  <Segment value="beta">Beta</Segment>
  <Segment value="gamma" disabled>Gamma</Segment>
{/snippet}

{#snippet longSegments()}
  <Segment value="alpha">Alpha and everything after it</Segment>
  <Segment value="beta">Beta and everything after it</Segment>
  <Segment value="gamma" disabled>Gamma and everything after it</Segment>
{/snippet}

{#snippet lead()}https://{/snippet}
{#snippet trail()}.example{/snippet}

<div class="type-properties">
  {#each sizes as size (size)}
    <div data-testid="input-{size}">
      <Input
        id="type-input-{size}"
        {size}
        label="Address"
        value="workers"
        leading={lead}
        trailing={trail}
      />
    </div>
    <div data-testid="input-units-{size}">
      <Input id="type-units-{size}" {size} label="Length" value="30" {units} unit="ms" />
    </div>
    <div data-testid="search-{size}">
      <SearchField id="type-search-{size}" {size} value="workers" shortcut="/" aria-label="Find" />
    </div>
    <div data-testid="segmented-{size}">
      <SegmentedControl id="type-segmented-{size}" {size} label="View" value="alpha">
        {@render segments()}
      </SegmentedControl>
    </div>
  {/each}

  <div data-testid="input-placeholder">
    <Input id="type-placeholder" aria-label="Empty" value="" placeholder="Search by name" />
  </div>
  <div data-testid="input-disabled">
    <Input id="type-disabled" label="Off" value="off" disabled />
  </div>
  <div data-testid="input-code">
    <Input id="type-code" variant="code" label="Pattern" value="[a-z]+" />
  </div>
  <div data-testid="input-bare">
    <Input id="type-bare" variant="bare" aria-label="Title" value="A title" trailing={trail} />
  </div>
  <div data-testid="input-own">
    <Input id="type-own" aria-label="Own size" value="own" />
  </div>
  <div data-testid="search-own">
    <SearchField id="type-search-own" value="own" aria-label="Own search" />
  </div>

  <div data-testid="number">
    <NumberInput id="type-number" label="Count" value={3} />
  </div>
  <div data-testid="duration" class="type-narrow">
    <DurationField id="type-duration" label="Timeout" value={30_000} />
  </div>
  <div data-testid="duration-fixed">
    <DurationField id="type-duration-fixed" label="Delay" value={30_000} unitSelectable={false} />
  </div>
  <div data-testid="phone"><PhoneInput id="type-phone" label="Phone" /></div>
  <div data-testid="time"><TimeField id="type-time" label="At" value="09:30" /></div>
  <div data-testid="date-range"><DateRangeField id="type-range" label="Between" /></div>
  <div data-testid="color"><ColorField id="type-color" aria-label="Color" value="#336699" /></div>
  <div data-testid="shortcut"><ShortcutField id="type-shortcut" label="Shortcut" /></div>
  <div data-testid="form-field">
    <FormField id="type-wrapped" label="Full name">
      <Input id="type-wrapped" value="Jane" />
    </FormField>
  </div>
  <div data-testid="setting-row">
    <SettingRow id="type-setting" label="Retention">
      {#snippet control()}
        <Input id="type-setting" value="30" />
      {/snippet}
    </SettingRow>
  </div>
  <!-- A control with a visible label of its own inside a row: the row's weight reaches it too. -->
  <div data-testid="setting-row-controls">
    <SettingRow id="type-row-select" label="Region">
      {#snippet control()}
        <Select id="type-row-select" label="Primary" options={[{ value: 'one', label: 'One' }]} />
      {/snippet}
    </SettingRow>
    <SettingRow id="type-row-combobox" label="Owner">
      {#snippet control()}
        <Combobox
          id="type-row-combobox"
          label="Person"
          options={[{ value: 'one', label: 'One' }]}
        />
      {/snippet}
    </SettingRow>
    <SettingRow id="type-row-multiple" label="Teams">
      {#snippet control()}
        <MultiSelect
          id="type-row-multiple"
          label="Watching"
          items={[{ id: 'one', label: 'One' }]}
        />
      {/snippet}
    </SettingRow>
    <SettingRow id="type-row-date" label="Expiry">
      {#snippet control()}
        <DatePicker id="type-row-date" label="Ends" />
      {/snippet}
    </SettingRow>
  </div>
  <!-- A field joined to a button in one border. -->
  <div data-testid="button-group">
    <ButtonGroup label="Key">
      <Input id="type-group" aria-label="API key" value="key" />
      <Button variant="secondary">Test a key</Button>
    </ButtonGroup>
  </div>
  <!-- Labels with a rule of their own, which the public weight does not reach. -->
  <div data-testid="own-select">
    <Select id="type-own-select" label="Region" options={[{ value: 'one', label: 'One' }]} />
  </div>
  <div data-testid="own-textarea"><Textarea id="type-own-textarea" label="Notes" /></div>
  <div data-testid="own-combobox">
    <Combobox id="type-own-combobox" label="Owner" options={[{ value: 'one', label: 'One' }]} />
  </div>
  <div data-testid="own-checkbox"><Checkbox id="type-own-checkbox" label="Notify me" /></div>

  <div data-testid="segmented-tabs">
    <SegmentedControl id="type-tabs" label="Sections" variant="tablist" value="alpha">
      {@render segments()}
    </SegmentedControl>
  </div>
  <div data-testid="segmented-stacked" class="type-narrow">
    <SegmentedControl id="type-stacked" label="Stacked" value="alpha">
      {@render longSegments()}
    </SegmentedControl>
  </div>
  <div data-testid="segmented-select" class="type-narrow">
    <SegmentedControl id="type-select" label="Chosen" overflow="select" value="alpha">
      {@render longSegments()}
    </SegmentedControl>
  </div>
  <div data-testid="segmented-named">
    <SegmentedControl id="type-named" label="Named" name="named" value="alpha">
      {@render segments()}
    </SegmentedControl>
  </div>
  <div data-testid="segmented-disabled">
    <SegmentedControl id="type-off" label="Off" value="alpha" disabled>
      {@render segments()}
    </SegmentedControl>
  </div>
  <div data-testid="segmented-own">
    <SegmentedControl id="type-segmented-own" label="Own" value="alpha">
      {@render segments()}
    </SegmentedControl>
  </div>

  {#each ['accent', 'night'] as const as tone (tone)}
    <div data-testid="band-{tone}">
      <PageHeader variant="hero" {tone} title="Band">
        {#snippet actions()}
          <SegmentedControl id="type-band-{tone}" label="Band view" value="alpha">
            {@render segments()}
          </SegmentedControl>
        {/snippet}
      </PageHeader>
    </div>
    <div data-testid="band-stacked-{tone}" class="type-narrow">
      <PageHeader variant="hero" {tone} title="Band">
        {#snippet actions()}
          <SegmentedControl id="type-band-stacked-{tone}" label="Band rows" value="alpha">
            {@render longSegments()}
          </SegmentedControl>
        {/snippet}
      </PageHeader>
    </div>
  {/each}

  <div data-testid="alert">
    <Alert heading="Deployment paused">A reviewer has to approve it.</Alert>
  </div>
  <div data-testid="callout">
    <Callout title="Before you start">Read the runbook.</Callout>
  </div>
  {#each ['default', 'flat', 'disclosure'] as const as variant (variant)}
    <div data-testid="collapsible-{variant}">
      <Collapsible trigger="Advanced settings" {variant}>Hidden until opened.</Collapsible>
    </div>
  {/each}

  {#if joinedCases}
    <div data-testid="joined-tooltip">
      <ButtonGroup label="Token">
        <Input id="type-joined-tooltip" aria-label="Token" value="token" />
        <Tooltip text="Copies the token">
          <Button variant="secondary">Copy</Button>
        </Tooltip>
      </ButtonGroup>
    </div>
    <div data-testid="joined-tooltip-icon">
      <ButtonGroup label="Secret">
        <Input id="type-joined-tooltip-icon" aria-label="Secret" value="secret" />
        <Tooltip text="Copies the secret">
          <Button variant="secondary" iconOnly label="Copy">C</Button>
        </Tooltip>
      </ButtonGroup>
    </div>
    <div data-testid="joined-number">
      <ButtonGroup label="Count">
        <NumberInput id="type-joined-number" aria-label="Count" value={3} />
        <Button variant="secondary">Apply</Button>
      </ButtonGroup>
    </div>
    <div data-testid="joined-hidden">
      <ButtonGroup label="Limit">
        <Input id="type-joined-hidden" label="Limit" labelVisible={false} value="3" />
        <Button variant="secondary">Apply</Button>
      </ButtonGroup>
    </div>
    <div data-testid="joined-described">
      <ButtonGroup label="Retries">
        <NumberInput
          id="type-joined-described"
          aria-label="Retries"
          description="Between 1 and 9."
          value={3}
        />
        <Button variant="secondary">Apply</Button>
      </ButtonGroup>
    </div>
  {/if}

  <!-- By id, not test id: the recorded parts of the other controls are read by test id. -->
  <div id="type-messages">
    <SettingRow
      id="type-message-row"
      label="Quiet hours"
      description="Between ten and seven."
      error="Pick an earlier end."
    >
      {#snippet control()}<Input id="type-message-row" value="22" />{/snippet}
    </SettingRow>
  </div>

  <button
    type="button"
    data-testid="open-modal"
    onclick={(event) => {
      opener = event.currentTarget;
      modalOpen = true;
    }}
  >
    Open dialog
  </button>
  <Modal
    bind:open={modalOpen}
    triggerRef={opener}
    title="Capture something worth remembering about this page"
  >
    <Input id="type-modal-input" label="Note" value="a note" />
  </Modal>
</div>

<style>
  .type-properties {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    max-inline-size: calc(var(--cinder-space-4) * 40);
  }

  .type-narrow {
    max-inline-size: calc(var(--cinder-space-4) * 11);
  }
</style>
