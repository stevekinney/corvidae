<!--
  Every state `account-states.playwright.ts` captures and checks (COR-3536): SignInForm, PasskeyList
  and SessionList. Each state is a region named by `data-state`, whose name starts with its component.
-->
<script lang="ts">
  import { PasskeyList, SessionList, SignInForm } from '@lostgradient/cinder';
  import type {
    PasskeySummary,
    SessionSummary,
    SignInAttempt,
    SignInError,
    SignInMethod,
    WayIn,
  } from '@lostgradient/cinder';

  const email: SignInMethod = {
    kind: 'email',
    startAction: '/auth/email',
    verifyAction: '/auth/email/verify',
    restartAction: '/auth/email/restart',
  };
  const methods: SignInMethod[] = [
    email,
    { kind: 'passkey', optionsAction: '/auth/options', verifyAction: '/auth/verify' },
    { kind: 'oauth', name: 'github', label: 'GitHub', href: '/auth/sign-in/github' },
    { kind: 'recovery', action: '/auth/recovery' },
  ];
  const start: SignInAttempt = { purpose: 'sign-in', step: 'start' };
  const code: SignInAttempt = { purpose: 'sign-in', step: 'email-code', email: 'ada@example.com' };
  const errors: SignInError[] = [
    'invalid-code',
    'expired',
    'wait',
    'refused',
    'use-existing-method',
    'provider-failed',
    'passkey-failed',
    'recent-sign-in-required',
    'last-way-in',
  ];

  const signIn: { state: string; methods: SignInMethod[]; attempt: SignInAttempt }[] = [
    { state: 'every-method', methods, attempt: start },
    { state: 'one-method', methods: [email], attempt: start },
    { state: 'code-step', methods, attempt: code },
    { state: 'confirm', methods, attempt: { ...start, purpose: 'confirm' } },
    { state: 'confirm-code', methods, attempt: { ...code, purpose: 'confirm' } },
    { state: 'busy', methods, attempt: start },
    { state: 'busy-code', methods, attempt: { ...code, purpose: 'confirm' } },
    {
      state: 'long-address',
      methods,
      attempt: {
        ...code,
        email: 'augusta.ada.king.countess.of.lovelace@analytical-engine.example.co.uk',
      },
    },
    { state: 'wrong-code', methods, attempt: { ...code, error: 'invalid-code' } },
    { state: 'expired-code', methods, attempt: { ...code, error: 'expired' } },
    { state: 'link', methods, attempt: { ...start, purpose: 'link' } },
    { state: 'link-code', methods, attempt: { ...code, purpose: 'link' } },
    { state: 'focused-code', methods, attempt: code },
    ...errors.map((error) => ({
      state: `error-${error}`,
      methods,
      attempt: { ...start, error, retryAt: '2027-03-03T15:40:00.000Z' },
    })),
  ];

  // Exactly 100 characters, one with places to break and one with none.
  const longName =
    'The laptop that lives on the desk by the window in the spare room of the house on Maple Street, Apt 2';
  const unbroken =
    'WorkLaptopBelongingToTheDepartmentOfAnalyticalEnginesAndDifferenceMachinesNumberFortyTwoSecondFloor1';

  const passkey = (index: number, name = `Laptop ${index}`): PasskeySummary => ({
    id: `passkey-${index}`,
    name,
    synced: index % 2 === 1,
    authenticatorId: 'authenticator',
    createdAt: '2026-01-05T17:00:00Z',
    lastUsedAt: '2026-03-02T17:00:00Z',
  });
  const waysFor = (passkeys: PasskeySummary[], others = true): WayIn[] => [
    ...passkeys.map((item) => ({ kind: 'passkey' as const, id: item.id, label: item.name })),
    ...(others ? [{ kind: 'email' as const, id: 'email', label: 'ada@example.com' }] : []),
  ];
  const twenty = Array.from({ length: 20 }, (_, index) => passkey(index + 1));
  const long = [passkey(1, longName), passkey(2, unbroken)];

  const passkeyStates = [
    { state: 'none', passkeys: [], waysIn: [] },
    { state: 'one', passkeys: [passkey(1)], waysIn: waysFor([passkey(1)], false) },
    { state: 'twenty', passkeys: twenty, waysIn: waysFor(twenty) },
    { state: 'long-name', passkeys: long, waysIn: waysFor(long) },
    { state: 'confirm-open', passkeys: long, waysIn: waysFor(long) },
    { state: 'messages', passkeys: [passkey(1)], waysIn: waysFor([passkey(1)]) },
  ];

  const session = (index: number, label = `Browser ${index}`): SessionSummary => ({
    id: `session-${index}`,
    method: ['passkey', 'email-code', 'oauth', 'recovery-code'][index % 4]!,
    ...(index % 4 === 2
      ? { provider: 'https://github.com', ...(index < 4 ? { providerLabel: 'GitHub' } : {}) }
      : {}),
    label,
    ...(index % 2 === 0 ? { place: 'Denver, Colorado' } : {}),
    lastActiveAt: '2026-03-02T17:00:00Z',
    current: index === 1,
  });

  const sessionStates = [
    { state: 'none', sessions: [] },
    { state: 'one', sessions: [session(1)] },
    { state: 'twenty', sessions: Array.from({ length: 20 }, (_, index) => session(index + 1)) },
    {
      state: 'long-name',
      sessions: [
        session(1, longName),
        session(2, unbroken),
        {
          ...session(6, 'Unnamed provider'),
          provider: 'https://accounts.identity.department-of-analytical-engines.example.co.uk',
        },
      ],
    },
    { state: 'messages', sessions: [session(1), session(2)] },
  ];
</script>

<main class="states">
  <h1 class="cinder-sr-only">Account states</h1>

  {#each signIn as item (item.state)}
    <section data-state={`sign-in-form-${item.state}`}>
      <SignInForm methods={item.methods} attempt={item.attempt} onPasskey={() => {}} />
    </section>
  {/each}

  {#each passkeyStates as item (item.state)}
    <section data-state={`passkey-list-${item.state}`}>
      <PasskeyList
        passkeys={item.passkeys}
        waysIn={item.waysIn}
        label={`Passkeys, ${item.state}`}
        removeAction="/auth/passkeys/remove"
        onAdd={() => {}}
        {...item.state === 'messages'
          ? { error: 'That passkey could not be removed.', status: 'Passkey added.' }
          : {}}
      />
    </section>
  {/each}

  {#each sessionStates as item (item.state)}
    <section data-state={`session-list-${item.state}`}>
      <SessionList
        sessions={item.sessions}
        label={`Sessions, ${item.state}`}
        endAction="/auth/sessions/end"
        {...item.state === 'messages'
          ? { error: 'That session could not be ended.', status: 'Session ended.' }
          : {}}
      />
    </section>
  {/each}
</main>

<style>
  .states {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-8);
    min-inline-size: 0;
  }
</style>
