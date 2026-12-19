<script lang="ts">
  import {
    ApprovalCard,
    Button,
    ButtonGroup,
    Carousel,
    DisclosureTrigger,
    JsonEditor,
    ListDetail,
    Pagination,
    ScrollArea,
    Select,
    SelectableRow,
    SideNavigation,
    SideNavigationItem,
    Sidebar,
    Sparkbar,
    Steps,
  } from '@lostgradient/cinder';

  const directions = ['ltr', 'rtl'] as const;
  const options = [{ value: 'draft', label: 'Draft' }];
  const steps = [
    { id: 'draft', label: 'Draft' },
    { id: 'review', label: 'Review' },
    { id: 'send', label: 'Send' },
  ];
  const slides = [
    { id: 'one', label: 'First slide' },
    { id: 'two', label: 'Second slide' },
  ];
  const items = ['First', 'Second'];
  let arabicQuestion = $state('هل توافق على الطلب؟');
</script>

<div dir="ltr">
  <Button onclick={() => (arabicQuestion = '')}>Clear Arabic approval question</Button>
  {#each ['Arabic', 'Latin'] as language (language)}
    <div data-approval-direction={language}>
      <ApprovalCard
        layout="row"
        question={language === 'Arabic' ? arabicQuestion : 'Approve this request?'}
        tool={{ name: 'run', label: 'Run', risk: 'medium' }}
        operation={{ kind: 'command', command: 'echo hello', argsPreview: { target: 'example' } }}
        policyVersion="policy-2026-06"
        idempotencyKey="direction-{language}"
        state="pending"
        onResolve={() => undefined}
      />
    </div>
  {/each}
</div>

{#each directions as direction (direction)}
  <div data-part="select" data-direction={direction} dir={direction}>
    <Select id="status-{direction}" label="Status" {options} />
  </div>

  <div data-part="scroll" data-direction={direction} dir={direction}>
    <ScrollArea
      direction="horizontal"
      label="Scrollable content"
      scrollFadeVisible
      class="cinder-_scroll-fade-inline-start"
    >
      <div class="wide-content">Scrollable content</div>
    </ScrollArea>
  </div>

  <div data-part="sidebar" data-direction={direction} dir={direction}>
    <Sidebar label="Workspace" collapsed railLabels mobileBreakpoint="1px">
      {#snippet navigation()}
        <SideNavigation ariaLabel="Workspace sections">
          <SideNavigationItem href="#inbox" label="Inbox" count={2}>
            {#snippet icon()}<span>I</span>{/snippet}
            Inbox
          </SideNavigationItem>
        </SideNavigation>
      {/snippet}
    </Sidebar>
  </div>

  <div data-part="sparkbar" data-direction={direction} dir={direction}>
    <Sparkbar value={0.31} label="Draft" />
  </div>

  <div data-part="button-group" data-direction={direction} dir={direction}>
    <ButtonGroup label="Document actions">
      <Button label="Save" />
      <Button label="Copy" />
      <Button label="Share" />
    </ButtonGroup>
  </div>

  <div data-part="steps" data-direction={direction} dir={direction}>
    <Steps {steps} label="Publishing progress" currentStep={0} />
  </div>

  <div data-part="list-detail" data-direction={direction} dir={direction}>
    <ListDetail
      {items}
      key={(item) => item}
      label="Documents"
      pushBelow={0}
      stackBelow={540}
      listCollapsible
    >
      {#snippet list(item, row)}
        <SelectableRow selected={row.selected} selectedState="current">
          {#snippet title()}{item}{/snippet}
        </SelectableRow>
      {/snippet}
      {#snippet detail(item)}
        <p>{item}</p>
      {/snippet}
    </ListDetail>
  </div>

  <div data-part="json-editor" data-direction={direction} dir={direction}>
    <JsonEditor id="payload-{direction}" label="Payload" value={'{"draft":true}'} />
  </div>

  <div data-part="carousel" data-direction={direction} dir={direction}>
    <Carousel {slides} label="Featured documents" autoplay={false} />
  </div>

  <div data-part="disclosure" data-direction={direction} dir={direction}>
    <DisclosureTrigger open={false}>Details</DisclosureTrigger>
  </div>

  <div data-part="pagination" data-direction={direction} dir={direction}>
    <Pagination currentPage={3} totalPages={10} />
  </div>
{/each}

<div dir="rtl">
  <div
    data-edge-case="rtl-descendant"
    data-cinder-edge-fade="inline"
    data-cinder-overflows-inline-start
  >
    Fade
  </div>
  <div dir="ltr">
    <div
      data-edge-case="ltr-island"
      data-cinder-edge-fade="inline"
      data-cinder-overflows-inline-end
    >
      Fade
    </div>
  </div>
</div>
<div dir="ltr">
  <div data-edge-case="ltr-descendant" data-cinder-edge-fade="inline">Fade</div>
  <div data-edge-case="local-rtl" dir="rtl" data-cinder-edge-fade="inline">Fade</div>
</div>

<style>
  [data-part] {
    inline-size: calc(var(--cinder-space-1) * 150);
    max-inline-size: 100%;
    margin-block-end: var(--cinder-space-4);
  }

  .wide-content {
    inline-size: 200%;
  }
</style>
