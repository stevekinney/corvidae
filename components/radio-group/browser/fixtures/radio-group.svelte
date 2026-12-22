<script lang="ts">
  import { default as RadioGroup } from '@lostgradient/radio-group/components/radio-group/index.ts';

  let plan = $state('pro');

  // Every state that draws a mark, opt-in by query so the default fixture and its baselines stay
  // as they are.
  const showMarks = new URLSearchParams(globalThis.location.search).has('marks');
</script>

<RadioGroup name="plan" label="Pricing tier" bind:value={plan}>
  <RadioGroup.Option id="plan-free" value="free" label="Free — for individuals exploring Cinder" />
  <RadioGroup.Option
    id="plan-pro"
    value="pro"
    label="Pro — small teams, includes private support"
  />
  <RadioGroup.Option
    id="plan-team"
    value="team"
    label="Team — SSO, audit logs, role-based access"
  />
</RadioGroup>

{#if showMarks}
  <div data-testid="marks">
    <RadioGroup name="mark-enabled" label="Enabled" value="one">
      <RadioGroup.Option id="mark-enabled-one" value="one" label="One" />
    </RadioGroup>
    <RadioGroup name="mark-disabled" label="Disabled" value="one" disabled>
      <RadioGroup.Option id="mark-disabled-one" value="one" label="One" />
    </RadioGroup>
  </div>
{/if}
