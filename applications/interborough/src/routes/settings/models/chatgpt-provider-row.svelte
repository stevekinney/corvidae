<script lang="ts">
  import {
    GroupedListItem,
    InlineLoading,
    StatusDot,
    type GroupedListItemAction,
  } from '@lostgradient/cinder';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';

  import { MODELS_COPY } from '~/src/application/copy/models.ts';
  import { showToast } from '~/src/application/toast-host.svelte';
  import {
    cancelChatgptSignIn,
    ChatgptRequestError,
    getChatgptConnection,
    signOutOfChatgpt,
    openChatgptSignIn,
    type ChatgptConnection,
  } from '~/src/lib/host-chatgpt.ts';
  import { getHostSession } from '~/src/lib/host-session.ts';
  import { queryKeys } from '~/src/lib/query.ts';

  interface Props {
    hasKey: boolean;
    locked: boolean;
    openKey: () => void;
  }

  let { hasKey, locked, openKey }: Props = $props();
  let active = $state<string>();
  let busy = $state(false);
  let failure = $state('');
  const UNFINISHED = 'ChatGPT sign-in didn’t finish. Try again.';

  const queryClient = useQueryClient();
  const connectionKey = ['host', 'chatgpt'] as const;
  const connection = createQuery(
    () => ({
      queryKey: connectionKey,
      queryFn: ({ signal }) => getChatgptConnection(signal),
      retry: false,
      // poll-reason: fallback
      refetchInterval: (query) => (query.state.data?.pending === true ? 1000 : 5000),
    }),
    undefined,
  );
  // A session the host does not answer is not held back, because the host refuses the write itself.
  const session = createQuery(
    () => ({
      queryKey: queryKeys.hostSession(),
      queryFn: ({ signal }) => getHostSession({ signal }),
      retry: false,
    }),
    undefined,
  );
  const canWrite = $derived(
    session.data === undefined || session.data.scopes.includes('settings:write'),
  );
  // The words point at the API-key action only where this person can use it, and where there is no
  // key yet: a saved one is said to be what the OpenAI API models run on.
  const keyOffered = $derived(!locked && canWrite);
  const savedKey = 'The saved API key is used for OpenAI API models.';
  const keyAdvice = $derived(
    hasKey ? ` ${savedKey}` : keyOffered ? ' Use an API key instead.' : '',
  );
  const cannotSignIn = $derived(`You can’t sign in to ChatGPT here.${keyAdvice}`);
  /** Who was refused a sign-in: the host refuses them again, until they or the page change. */
  let refused = $state<{ readonly subject: string | undefined }>();
  const signInRefused = $derived(
    refused !== undefined &&
      (refused.subject === undefined || refused.subject === session.data?.subject),
  );
  const current = $derived(connection.data);
  const blocked = $derived(locked || current?.available !== true);
  const pending = $derived(current?.pending === true || active !== undefined);
  // Unknown is not signed out: the host could not read the account, or never answered at all. The
  // error count stands while a later read is under way, so the row does not flicker signed out.
  const unknown = $derived(
    current?.accountUnknown === true || (current === undefined && connection.errorUpdateCount > 0),
  );
  const expired = $derived(current?.expired === true);
  const notGranted = $derived(
    current?.planUse === 'not_granted' || current?.issue === 'not-eligible',
  );
  const limited = $derived(current?.issue === 'usage-limit');

  /** What a saved account the host's policy refuses says, and what it offers beside Sign out. */
  type Denial = {
    readonly status: string;
    readonly message: string;
    readonly offers?: 'sign-in' | 'retry';
  };
  const unusable = $derived<Denial>({
    status: 'Plan unavailable',
    message: `Agents can’t run on this plan here.${keyAdvice}`,
  });
  const denials = $derived<Record<NonNullable<ChatgptConnection['denied']>, Denial>>({
    selection: {
      status: 'Plan not chosen',
      message: 'Sign in again to choose the plan, so agents can run on it.',
      offers: 'sign-in',
    },
    unavailable: {
      status: 'Plan not checked',
      message: 'The plan couldn’t be checked, so agents can’t run on it now.',
      offers: 'retry',
    },
    deployment: unusable,
    permission: unusable,
    workload: unusable,
    billing: unusable,
    unsupported: unusable,
  });
  const denial = $derived(current?.denied === undefined ? undefined : denials[current.denied]);

  function refreshModels(): void {
    void queryClient.invalidateQueries({ queryKey: queryKeys.hostProviders() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.decisionModels() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.agents.catalog() });
    void queryClient.invalidateQueries({ queryKey: ['agents', 'models'] });
  }

  // Status may change through OAuth in another tab, during a reload, or on the host.
  const catalogVisibility = $derived(
    current === undefined || unknown
      ? undefined
      : notGranted
        ? 'hidden'
        : expired
          ? 'unavailable'
          : current.signedIn
            ? 'visible'
            : 'hidden',
  );
  let previousVisibility: typeof catalogVisibility;
  $effect(() => {
    const visibility = catalogVisibility;
    if (visibility === undefined || visibility === previousVisibility) return;
    previousVisibility = visibility;
    refreshModels();
  });

  $effect(() => {
    const attempt = current?.attempt;
    const started = active;
    if (current === undefined || busy) return;
    if (current.pending) {
      if (attempt?.outcome === 'pending' && attempt.id !== started) active = attempt.id;
      return;
    }
    if (started === undefined) return;
    untrack(() => {
      active = undefined;
      if (attempt?.id === started && attempt.outcome === 'completed') {
        failure = '';
        refreshModels();
        void showToast('Signed in to ChatGPT');
      } else if (attempt?.id === started || attempt === undefined) {
        failure = UNFINISHED;
      }
    });
  });

  async function start(): Promise<void> {
    if (busy || blocked || signInRefused) return;
    failure = '';
    busy = true;
    try {
      const started = await openChatgptSignIn();
      active = started.attemptId;
      await connection.refetch();
    } catch (error) {
      // Refused: another member holds the plan, or this session may not write. Neither is said.
      if (error instanceof ChatgptRequestError && error.status === 403) {
        refused = { subject: session.data?.subject };
      } else {
        failure = UNFINISHED;
      }
    } finally {
      busy = false;
    }
  }

  async function retry(): Promise<void> {
    if (busy) return;
    busy = true;
    failure = '';
    try {
      await connection.refetch();
    } finally {
      busy = false;
    }
  }

  async function reopen(): Promise<void> {
    const attemptId = active ?? current?.attempt?.id;
    if (busy || attemptId === undefined) return;
    try {
      await openChatgptSignIn(attemptId);
    } catch {
      failure = UNFINISHED;
      await connection.refetch();
    }
  }

  async function cancel(): Promise<void> {
    const attemptId = active ?? current?.attempt?.id;
    if (busy || attemptId === undefined) return;
    busy = true;
    try {
      await cancelChatgptSignIn(attemptId);
      active = undefined;
      await connection.refetch();
    } catch {
      failure = 'ChatGPT sign-in could not be canceled. Try again.';
    } finally {
      busy = false;
    }
  }

  async function signOut(): Promise<void> {
    if (busy) return;
    busy = true;
    failure = '';
    try {
      const result = await signOutOfChatgpt();
      await connection.refetch();
      refreshModels();
      if (!result.clearedLocally) {
        failure = 'ChatGPT is still connected. Try signing out again.';
      } else if (result.revocation === 'not_confirmed') {
        void showToast('Signed out of ChatGPT here. ChatGPT did not confirm revocation.');
      } else {
        void showToast('Signed out of ChatGPT');
      }
    } catch {
      failure = 'Could not sign out of ChatGPT. Try again.';
    } finally {
      busy = false;
    }
  }

  const keyAction = $derived<GroupedListItemAction>({
    label: hasKey ? 'Manage' : 'Use an API key',
    ...(hasKey ? { accessibleName: 'Manage OpenAI' } : {}),
    disabled: locked,
    ...(locked ? { disabledReason: MODELS_COPY.locked } : {}),
    changes: false,
    onclick: () => {
      failure = '';
      openKey();
    },
  });

  const signOutAction: GroupedListItemAction = {
    label: 'Sign out',
    changes: true,
    onclick: () => void signOut(),
  };

  const actions = $derived.by((): GroupedListItemAction[] => {
    if (pending) {
      return [
        {
          label: 'Open the sign-in page again',
          disabled: busy,
          onclick: () => void reopen(),
        },
        { label: 'Cancel', changes: true, disabled: busy, onclick: () => void cancel() },
      ];
    }
    const signOutNow = { ...signOutAction, disabled: busy };
    const retryAction: GroupedListItemAction = {
      label: 'Retry',
      disabled: busy,
      onclick: () => void retry(),
    };
    const signInAgain: GroupedListItemAction = {
      label: 'Sign in again',
      variant: 'primary',
      changes: true,
      disabled: busy || signInRefused,
      ...(signInRefused ? { disabledReason: cannotSignIn } : {}),
      onclick: () => void start(),
    };
    if (unknown) return [keyAction, retryAction];
    if (expired) return [signOutNow, signInAgain];
    if (notGranted) return [keyAction, signOutNow];
    if (denial !== undefined) {
      const offered =
        denial.offers === 'sign-in'
          ? [signInAgain]
          : denial.offers === 'retry'
            ? [retryAction]
            : [];
      return [keyAction, signOutNow, ...offered];
    }
    if (current?.signedIn === true) return [keyAction, signOutNow];
    return [
      keyAction,
      {
        label: 'Continue with ChatGPT',
        changes: true,
        disabled: blocked || busy || signInRefused,
        ...(signInRefused ? { disabledReason: cannotSignIn } : {}),
        onclick: () => void start(),
      },
    ];
  });
</script>

<GroupedListItem
  data-provider="openai"
  data-chatgpt-pending={pending || undefined}
  {actions}
  actionsTogether={actions.length < 3}
>
  {#snippet title()}OpenAI{/snippet}
  {#snippet subtitle()}
    {#if pending}
      <InlineLoading status="active" description="Waiting for you to sign in in your browser" />
    {:else if unknown}
      <StatusDot status="warning" label="Not checked" labelVisible />
      <span class="account">
        Your ChatGPT account couldn’t be checked. {hasKey
          ? `Retry. ${savedKey}`
          : keyOffered
            ? 'Retry, or use an API key.'
            : 'Retry.'}
      </span>
    {:else if expired}
      <StatusDot status="warning" label="Sign in again" labelVisible />
      <span class="account">
        Your ChatGPT sign-in{current?.email ? ` for ${current.email}` : ''} expired, so runs on the plan
        stop until you sign in again.
      </span>
    {:else if notGranted}
      <StatusDot
        status="warning"
        label={current?.issue === 'not-eligible' ? 'Account not eligible' : 'Plan use not granted'}
        labelVisible
      />
      <span class="account">
        {current?.email ? `Signed in as ${current.email}. ` : ''}
        {current?.issue === 'not-eligible'
          ? 'This account’s plan is unavailable for agent runs.'
          : 'This account’s plan doesn’t include use outside ChatGPT, so agents can’t run on it.'}
      </span>
    {:else if limited}
      <StatusDot status="warning" label="Plan limit reached" labelVisible />
      <span class="account">
        {current?.email ? `Signed in as ${current.email}. ` : ''}
        {current?.denied === 'selection'
          ? 'Your ChatGPT plan reached its limit. After it resets, sign in again so agents can use it.'
          : 'Runs on your ChatGPT plan stop until the limit resets.'}
        <a href="https://chatgpt.com/#settings/usage" target="_blank" rel="noreferrer"
          >Manage usage</a
        >
      </span>
    {:else if denial !== undefined}
      <StatusDot status="warning" label={denial.status} labelVisible />
      <span class="account">
        {current?.email ? `Signed in as ${current.email}. ` : ''}{denial.message}
      </span>
    {:else if current?.signedIn}
      <StatusDot status="success" label="Connected" labelVisible />, GPT models on your ChatGPT plan
      <span class="account">
        {current.email ? `Signed in as ${current.email}. ` : ''}Your ChatGPT plan covers agent runs.
        {#if hasKey}The saved API key is used for OpenAI API models.{/if}
      </span>
    {:else}
      {#if hasKey}<StatusDot status="success" label="Connected" labelVisible />,{' '}
      {/if}GPT models, on a ChatGPT plan or an API key
      {#if current?.available === false}
        <span class="account"
          >ChatGPT sign-in needs Interborough running on your own computer, so it is unavailable on
          this host.</span
        >
      {/if}
    {/if}
    {#if signInRefused && current?.signedIn !== true}
      <span class="account failure" role="status">{cannotSignIn}</span>
    {:else if failure !== '' && !(failure === UNFINISHED && current?.signedIn === true)}
      <span class="account failure" role="status">{failure}</span>
    {/if}
  {/snippet}
</GroupedListItem>

<style>
  :global([data-chatgpt-pending] [data-changes]) {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .account {
    display: block;
    overflow-wrap: anywhere;
  }
  .failure {
    color: var(--cinder-status-danger-text);
  }
</style>
