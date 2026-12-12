<script lang="ts" module>
  export const title = 'Compact on narrow screens';
  export const description =
    'narrowLayout="compact" keeps the stepper one row at 32rem and narrower, naming only the current step below it. Each step’s link stays on its marker.';
</script>

<script lang="ts">
  import { Steps, type StepItem } from '@lostgradient/cinder';

  const steps: StepItem[] = [
    { id: 'account', label: 'Account', href: '#account' },
    { id: 'profile', label: 'Profile', href: '#profile' },
    { id: 'invite', label: 'Invite teammates', href: '#invite' },
    { id: 'review', label: 'Review', href: '#review' },
  ];
</script>

<Steps {steps} currentStep={2} narrowLayout="compact" label="Onboarding" />
