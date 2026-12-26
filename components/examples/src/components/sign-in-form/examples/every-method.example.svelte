<script lang="ts" module>
  export const title = 'Every method';
  export const description = 'An emailed code, a passkey, another service and a recovery code.';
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
    {
      kind: 'passkey',
      optionsAction: '/auth/passkey/options',
      verifyAction: '/auth/passkey/verify',
    },
    { kind: 'oauth', name: 'github', label: 'GitHub', href: '/auth/sign-in/github' },
    { kind: 'recovery', action: '/auth/recovery' },
  ]}
  attempt={{ purpose: 'sign-in', step: 'start' }}
  onPasskey={() => {}}
/>
