<script lang="ts">
  import { Button, Steps, type StepItem } from '@lostgradient/cinder';

  const steps = [
    { id: 'account', label: 'Account', description: 'Set up your account', href: '#account' },
    { id: 'details', label: 'Details', description: 'Add your details', href: '#details' },
    { id: 'review', label: 'Review', description: 'Review your choices', href: '#review' },
  ];

  const parameters = new URLSearchParams(globalThis.location.search);
  const showUnknown = parameters.has('unknown');
  const showWrapped = parameters.has('wrapped');
  const showCompact = parameters.has('compact');
  const setupSteps: StepItem[] = [
    { id: 'account', label: 'Account', description: 'Your sign-in', href: '#account' },
    { id: 'profile', label: 'Profile', description: 'About you', href: '#profile' },
    {
      id: 'invite',
      label:
        'Invite your teammates and choose what each of them can see and change in every project',
      description: 'Share access',
      href: '#invite',
    },
    { id: 'confirm', label: 'Confirm', description: 'Check and finish', href: '#confirm' },
  ];
  const releaseSteps: StepItem[] = [
    'Summary',
    'Changed files',
    'Test results',
    'Security',
    'Accessibility',
    'Release notes',
    'Publish',
  ].map((label, index) => ({ id: `release-${index}`, label, href: `#release-${index}` }));
  const rolloutSteps: StepItem[] = [
    { id: 'plan', label: 'Plan' },
    { id: 'prepare', label: 'Prepare' },
    {
      id: 'ramp',
      label: 'Ramp traffic in stages',
      description: 'Increase traffic in small batches to limit impact.',
    },
    {
      id: 'watch',
      label: 'Watch the rollout closely',
      description: 'Check error rates and latency as more users join.',
    },
    { id: 'promote', label: 'Promote' },
    { id: 'finish', label: 'Finish' },
  ];
  const interactiveRolloutSteps = rolloutSteps.map((step) => ({ ...step, href: `#${step.id}` }));
  const saved: StepItem = { id: 'saved', label: 'Saved your choice', done: true };
  const submitted: StepItem = { id: 'submitted', label: 'Sent request', done: true };
  const confirmation: StepItem = { id: 'confirmation', label: 'Confirm outcome' };
  const unknown: StepItem = { ...confirmation, state: 'unknown' };
  const refresh: StepItem = { id: 'refresh', label: 'Refresh results' };
</script>

{#if showCompact}
  <div class="compact-steps-fixture">
    <Steps steps={setupSteps} currentStep={2} narrowLayout="compact" label="Compact setup" />
    <Steps steps={releaseSteps} currentStep={3} narrowLayout="compact" label="Compact release" />
    <Steps steps={setupSteps} currentStep={2} label="Stacked setup" />
  </div>
{:else if showWrapped}
  <div class="wrapped-steps-fixture">
    <Steps
      steps={interactiveRolloutSteps}
      orientation="horizontal"
      currentStep={2}
      label="Interactive rollout"
    />
    <Steps steps={rolloutSteps} orientation="horizontal" currentStep={2} label="Rollout progress" />
  </div>
{:else}
  <div class="steps-fixture">
    <Steps {steps} currentStep={0} label="Checkout progress" />
  </div>
{/if}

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
  .compact-steps-fixture {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-6);
  }

  .wrapped-steps-fixture {
    display: grid;
    gap: var(--cinder-space-6);
    inline-size: min(calc(var(--cinder-space-6) * 22.5), 100%);
  }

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
