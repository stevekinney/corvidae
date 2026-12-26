<script lang="ts" module>
  export const title = 'Entering an emailed code';
  export const description = 'The second step, after a code that did not work.';
</script>

<script lang="ts">
  import { SignInForm } from '@lostgradient/cinder';
</script>

<SignInForm
  methods={[
    {
      kind: 'email',
      startAction: '/auth/email',
      verifyAction: '/auth/email/verify',
      restartAction: '/auth/email/restart',
    },
  ]}
  attempt={{
    purpose: 'sign-in',
    step: 'email-code',
    email: 'ada@example.com',
    error: 'invalid-code',
  }}
/>
