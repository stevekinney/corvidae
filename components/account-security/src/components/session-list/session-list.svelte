<script lang="ts" module>
  export type {
    SessionListProps,
    SessionListSchemaProps,
    SessionSummary,
  } from './session-list.types.ts';
</script>

<script lang="ts">
  import LogOut from '@lucide/svelte/icons/log-out';

  import Alert from '@lostgradient/alert/components/alert/alert.svelte';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { breakHintParts } from '@lostgradient/copyable-value/components/copyable-value/copyable-value-parts.ts';
  import DataList from '@lostgradient/data-list/components/data-list/data-list.svelte';
  import EmptyState from '@lostgradient/empty-state/components/empty-state/empty-state.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import RelativeTime from '@lostgradient/relative-time/components/relative-time/relative-time.svelte';

  import type { SessionListProps, SessionSummary } from './session-list.types.ts';
  import './session-list.css';

  let {
    sessions,
    endAction,
    returnTo,
    error,
    status,
    label = 'Sessions',
    currentLabel = 'Current',
    unnamedLabel = 'Unnamed device',
    lastActiveLabel = 'Last active',
    endLabel = (name: string) => `End session on ${name}`,
    endOthersLabel = 'End all other sessions',
    passkeyMethodLabel = 'Signed in with a passkey',
    emailCodeMethodLabel = 'Signed in with an email code',
    recoveryCodeMethodLabel = 'Signed in with a recovery code',
    oauthMethodLabel = 'Signed in with',
    linkedAccountLabel = 'a linked account',
    otherMethodLabel = (method: string) => `Signed in with ${method}`,
    emptyTitle = 'No sessions',
    emptyDescription = 'Devices that are signed in to your account appear here.',
    loadingStatus = 'Ending',
    class: customClassName,
    ...rest
  }: SessionListProps = $props();

  const submission = createFormSubmission();
  const others = $derived(sessions.some((session) => !session.current));

  function methodText(method: string): string {
    if (method === 'passkey') return passkeyMethodLabel;
    if (method === 'email-code') return emailCodeMethodLabel;
    if (method === 'recovery-code') return recoveryCodeMethodLabel;
    if (method === 'oauth') return oauthMethodLabel;
    return otherMethodLabel(method);
  }

  /** The provider to name beside the method. `email` alone repeats what an email code says. */
  function providerText(session: SessionSummary): string | undefined {
    if (session.providerLabel !== undefined) return session.providerLabel;
    if (session.provider === 'email') return undefined;
    if (session.provider !== undefined) return session.provider;
    return session.method === 'oauth' ? linkedAccountLabel : undefined;
  }
</script>

<svelte:window onpageshow={submission.onpageshow} />

{#snippet hiddenReturnTo()}
  {#if returnTo !== undefined}
    <input type="hidden" name="returnTo" value={returnTo} />
  {/if}
{/snippet}

<div {...rest} class={classNames('cinder-session-list', customClassName)}>
  {#if error}
    <Alert variant="danger">{error}</Alert>
  {/if}
  <!-- Always in the page, so what is written into it later is announced. -->
  <p class={classNames('cinder-session-list__status', !status && 'cinder-sr-only')} role="status">
    {status}
  </p>

  {#if sessions.length === 0}
    <EmptyState title={emptyTitle} description={emptyDescription} />
  {:else}
    <DataList items={sessions} key={(session) => session.id} aria-label={label}>
      {#snippet children(session)}
        {const name = $derived(session.label || unnamedLabel)}
        {const provider = $derived(providerText(session))}
        <li class="cinder-session-list__row">
          <div class="cinder-session-list__text">
            <span class="cinder-session-list__heading">
              <span class="cinder-session-list__name">{name}</span>
              {#if session.current}
                <Badge size="sm" variant="success">{currentLabel}</Badge>
              {/if}
            </span>
            <span class="cinder-session-list__facts">
              <span>
                {methodText(session.method)}
                {#if provider !== undefined}
                  {const issuer = $derived(
                    session.providerLabel === undefined && session.provider !== undefined,
                  )}
                  <!-- No whitespace between the parts: a space there is a place to break. -->
                  <span
                    class={classNames(
                      'cinder-session-list__provider',
                      issuer && 'cinder-session-list__issuer',
                    )}
                    >{#if issuer}{#each breakHintParts(provider) as part, index (index)}{#if index > 0}<wbr
                          />{/if}{part}{/each}{:else}{provider}{/if}</span
                  >
                {/if}
              </span>
              {#if session.place !== undefined}
                <span>{session.place}</span>
              {/if}
              <span>
                {lastActiveLabel}
                <RelativeTime date={session.lastActiveAt} inSentence />
              </span>
            </span>
          </div>
          {#if !session.current}
            <form
              class="cinder-session-list__end"
              method="post"
              action={endAction}
              onsubmit={submission.onsubmit(`session:${session.id}`)}
            >
              <input type="hidden" name="id" value={session.id} />
              {@render hiddenReturnTo()}
              <Button
                type="submit"
                iconOnly
                variant="ghost-danger"
                aria-label={endLabel(name)}
                title={endLabel(name)}
                data-cinder-hit-target="44"
                loading={submission.isPending(`session:${session.id}`)}
                {loadingStatus}
              >
                <LogOut size={16} />
              </Button>
            </form>
          {/if}
        </li>
      {/snippet}
    </DataList>
    {#if others}
      <form
        class="cinder-session-list__actions"
        method="post"
        action={endAction}
        onsubmit={submission.onsubmit('others')}
      >
        <input type="hidden" name="scope" value="others" />
        {@render hiddenReturnTo()}
        <Button
          type="submit"
          variant="soft-danger"
          label={endOthersLabel}
          loading={submission.isPending('others')}
          {loadingStatus}
        >
          {#snippet leadingIcon()}
            <LogOut size={16} />
          {/snippet}
        </Button>
      </form>
    {/if}
  {/if}
</div>
