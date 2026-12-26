<!--
  The forms of SignInForm, PasskeyList and SessionList (COR-3536). It reads no browser global, so
  `unhydrated-account-forms.playwright.ts` renders this file on the server and serves the HTML
  without scripts, and the fixture host mounts it for the hydrated cases.
-->
<script lang="ts">
  import { PasskeyList, SessionList, SignInForm } from '@lostgradient/cinder';
  import type { SignInAttempt, SignInMethod } from '@lostgradient/cinder';

  const base = '/server-rendered/account';
  const returnTo = '/dashboard';
  const methods: SignInMethod[] = [
    {
      kind: 'email',
      startAction: `${base}/email`,
      verifyAction: `${base}/email/verify`,
      restartAction: `${base}/email/restart`,
    },
    {
      kind: 'passkey',
      optionsAction: `${base}/passkey/options`,
      verifyAction: `${base}/passkey/verify`,
    },
    { kind: 'oauth', name: 'github', label: 'GitHub', href: `${base}/sign-in/github` },
    { kind: 'recovery', action: `${base}/recovery` },
  ];
  const sent: SignInAttempt = { purpose: 'sign-in', step: 'email-code', email: 'ada@example.com' };

  const passkey = (id: string, name: string) => ({
    id,
    name,
    synced: true,
    authenticatorId: 'authenticator',
    createdAt: '2026-01-05T17:00:00Z',
    lastUsedAt: '2026-03-02T17:00:00Z',
  });

  let moving = $state<SignInAttempt>({ purpose: 'sign-in', step: 'start' });
  let asked = $state<string[]>([]);
</script>

<div data-testid="start">
  <SignInForm
    {methods}
    {returnTo}
    attempt={{ purpose: 'sign-in', step: 'start' }}
    onPasskey={(request) => void asked.push(request)}
  />
  <p data-testid="asked">{asked.join(' ')}</p>
</div>

<div data-testid="code">
  <SignInForm {methods} {returnTo} attempt={sent} />
</div>

<div data-testid="moving">
  <button type="button" onclick={() => (moving = sent)}>Send the code</button>
  <SignInForm methods={methods.slice(0, 1)} attempt={moving} />
</div>

<div data-testid="passkeys">
  <PasskeyList
    passkeys={[passkey('laptop', 'Work laptop'), passkey('key', 'Security key')]}
    waysIn={[
      { kind: 'passkey', id: 'laptop', label: 'Work laptop' },
      { kind: 'passkey', id: 'key', label: 'Security key' },
      { kind: 'email', id: 'address', label: 'ada@example.com' },
    ]}
    removeAction={`${base}/passkeys/remove`}
    {returnTo}
  />
</div>

<div data-testid="only-passkey">
  <PasskeyList
    passkeys={[passkey('only', 'Only laptop')]}
    waysIn={[{ kind: 'passkey', id: 'only', label: 'Only laptop' }]}
    removeAction={`${base}/passkeys/remove`}
  />
</div>

<div data-testid="sessions">
  <SessionList
    sessions={[
      {
        id: 'here',
        method: 'passkey',
        label: 'Firefox on Linux',
        lastActiveAt: '2026-03-02T17:00:00Z',
        current: true,
      },
      {
        id: 'phone',
        method: 'email-code',
        label: 'Safari on iPhone',
        lastActiveAt: '2026-02-27T09:30:00Z',
        current: false,
      },
    ]}
    endAction={`${base}/sessions/end`}
    {returnTo}
  />
</div>

<!-- A start step for which the server already knows the address. It stays last: placed above the
     code step, the scriptless "the code form posts the code" never saw its button hold still. -->
<div data-testid="supplied">
  <SignInForm {methods} attempt={{ purpose: 'sign-in', step: 'start', email: 'ada@example.com' }} />
</div>
