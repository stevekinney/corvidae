<script lang="ts">
  import { Button, Steps, type StepItem } from '@lostgradient/cinder';

  const steps = [
    { id: 'account', label: 'Account', description: 'Set up your account', href: '#account' },
    { id: 'details', label: 'Details', description: 'Add your details', href: '#details' },
    { id: 'review', label: 'Review', description: 'Review your choices', href: '#review' },
  ];

  const showUnknown = new URLSearchParams(globalThis.location.search).has('unknown');
  const saved: StepItem = { id: 'saved', label: 'Saved your choice', done: true };
  const submitted: StepItem = { id: 'submitted', label: 'Sent request', done: true };
  const confirmation: StepItem = { id: 'confirmation', label: 'Confirm outcome' };
  const unknown: StepItem = { ...confirmation, state: 'unknown' };
  const refresh: StepItem = { id: 'refresh', label: 'Refresh results' };
</script>

<div class="steps-fixture">
  <Steps {steps} currentStep={0} label="Checkout progress" />
</div>

{#if showUnknown}
  <section class="unknown-fixtures" aria-label="Unknown step examples">
    <div>
      <Steps variant="status" label="Unknown before pending" steps={[saved, unknown, refresh]} />
    </div>
    <div>
      <Steps variant="status" label="Unknown last" steps={[saved, submitted, unknown]} />
    </div>
    <div>
      <Steps
        variant="checklist"
        heading="Workflow checklist"
        steps={[saved, { ...unknown, action: reviewOutcome }, refresh]}
      />
    </div>
    <div>
      <Steps variant="status" label="Current step control" steps={[saved, confirmation, refresh]} />
    </div>
    <div>
      <Steps
        variant="status"
        label="Pending row control"
        steps={[saved, submitted, refresh, confirmation]}
      />
    </div>
  </section>
{/if}

{#snippet reviewOutcome()}
  <Button variant="secondary" label="View details" />
{/snippet}

<style>
  .unknown-fixtures {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-4);
    margin-block-start: var(--cinder-space-4);
  }

  .unknown-fixtures > div {
    inline-size: calc(var(--cinder-space-1) * 85.75);
    max-inline-size: 100%;
    min-inline-size: 0;
  }
</style>
