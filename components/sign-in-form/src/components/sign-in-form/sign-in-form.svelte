<script lang="ts" module>
  export type {
    EmailSignInMethod,
    OAuthSignInMethod,
    PasskeyRequest,
    PasskeySignInMethod,
    RecoverySignInMethod,
    SignInAttempt,
    SignInError,
    SignInFormProps,
    SignInFormSchemaProps,
    SignInMethod,
    SignInPurpose,
  } from './sign-in-form.types.ts';
</script>

<script lang="ts">
  import KeyRound from '@lucide/svelte/icons/key-round';
  import { tick, untrack } from 'svelte';

  import Alert from '@lostgradient/alert/components/alert/alert.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Collapsible from '@lostgradient/collapsible/components/collapsible/collapsible.svelte';
  import Divider from '@lostgradient/divider/components/divider/divider.svelte';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import {
    UNHYDRATED_ATTRIBUTE,
    unhydratedElement,
  } from '@lostgradient/foundation/_internal/unhydrated-element.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import Input from '@lostgradient/input/components/input/input.svelte';
  import PinInput from '@lostgradient/pin-input/components/pin-input/pin-input.svelte';

  import { ERROR_COPY, PURPOSE_COPY, WAIT_COPY } from './sign-in-form.copy.ts';
  import type {
    EmailSignInMethod,
    PasskeySignInMethod,
    RecoverySignInMethod,
    SignInFormProps,
  } from './sign-in-form.types.ts';
  import './sign-in-form.css';

  let {
    methods,
    attempt,
    returnTo,
    onPasskey,
    headingLevel = 2,
    title,
    emailLabel = 'Email address',
    emailSubmitLabel,
    passkeyLabel,
    oauthLabel,
    recoveryTriggerLabel = 'Use a recovery code',
    recoveryCodeLabel = 'Recovery code',
    recoverySubmitLabel,
    codeSentLabel = 'We sent a code to',
    codeLabel = 'Code',
    verifyLabel,
    resendLabel,
    changeAddressLabel,
    dividerLabel = 'or',
    loadingStatus = 'Submitting',
    errorMessages,
    waitMessage = WAIT_COPY,
    providerIcon,
    class: customClassName,
    ...rest
  }: SignInFormProps = $props();

  const id = $props.id();
  const localeContext = getLocaleContext();
  const submission = createFormSubmission();
  // An application may pass on a name its types do not hold, and one such as `constructor` is on
  // every object, so each lookup reads own keys only.
  const copy = $derived(
    Object.hasOwn(PURPOSE_COPY, attempt.purpose)
      ? PURPOSE_COPY[attempt.purpose]
      : PURPOSE_COPY['sign-in'],
  );

  const email = $derived(
    methods.find((method): method is EmailSignInMethod => method.kind === 'email'),
  );
  const passkey = $derived(
    methods.find((method): method is PasskeySignInMethod => method.kind === 'passkey'),
  );
  const recovery = $derived(
    methods.find((method): method is RecoverySignInMethod => method.kind === 'recovery'),
  );
  const codeStep = $derived(attempt.step === 'email-code' && email !== undefined);

  // False in server HTML and until mount.
  let mounted = $state(false);
  $effect(() => {
    mounted = true;
  });

  // Read before the template writes state over what a person typed into server HTML. PinInput does
  // the same for the one-time code.
  const typedAddress = untrack(() => unhydratedElement(`${id}-email`, 'input')?.value);
  const typedRecoveryCode = untrack(() => unhydratedElement(`${id}-recovery`, 'input')?.value);

  // Whether this form takes over server HTML, whose title carries the mark until its form mounts.
  // By the mark and not the id alone, since separate server renders on one page repeat an id.
  const served =
    typeof document !== 'undefined' &&
    document.querySelector(`[id="${id}-title"][${UNHYDRATED_ATTRIBUTE}]`) !== null;

  let address = $state(untrack(() => typedAddress ?? attempt.email ?? ''));
  let recoveryCode = $state(typedRecoveryCode ?? '');
  // The first run must not put the server's address back over the one typed.
  let keepsTypedAddress = typedAddress !== undefined;
  $effect(() => {
    const next = attempt.email;
    if (keepsTypedAddress) {
      keepsTypedAddress = false;
      return;
    }
    if (next !== undefined) untrack(() => (address = next));
  });

  // The server knows no one's time zone, so it says UTC; a mounted form says the person's own.
  function formatTime(time: string): string | undefined {
    const date = new Date(time);
    if (!Number.isFinite(date.getTime())) return undefined;
    return new Intl.DateTimeFormat(localeContext?.locale ?? 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
      ...(mounted ? {} : { timeZone: 'UTC' }),
    }).format(date);
  }

  const errorText = $derived.by(() => {
    const { error, retryAt } = attempt;
    if (error === undefined) return undefined;
    const time = error === 'wait' && retryAt !== undefined ? formatTime(retryAt) : undefined;
    if (time !== undefined) return waitMessage(time);
    if (!Object.hasOwn(ERROR_COPY, error)) return undefined;
    return errorMessages?.[error] ?? ERROR_COPY[error];
  });
  // An error about a code sits on the field that takes that code; any other stands above the form.
  const codeError = $derived(
    codeStep && (attempt.error === 'invalid-code' || attempt.error === 'expired')
      ? errorText
      : undefined,
  );
  const recoveryError = $derived(
    !codeStep && recovery !== undefined && attempt.error === 'invalid-code' ? errorText : undefined,
  );
  const formError = $derived(
    codeError === undefined && recoveryError === undefined ? errorText : undefined,
  );

  // Focus goes to the code field with the code step. A form that arrives saying why the last try
  // failed puts it on the field the error belongs to, or else on the alert: a page load announces
  // neither. A form already on the page announces an error by itself, so focus stays where it is.
  let root: HTMLElement | undefined = $state();
  let arrived = false;
  $effect(() => {
    const atCodeStep = codeStep;
    if (root === undefined) return;
    const form = root;
    const arriving = !arrived;
    arrived = true;
    const alerts = arriving && untrack(() => formError !== undefined);
    const recovers = arriving && untrack(() => recoveryError !== undefined);
    if (!atCodeStep && !alerts && !recovers) return;
    // A person can be typing anywhere on a served page by the time its script arrives.
    const yields = served && arriving && untrack(() => errorText !== undefined);
    void moveFocus(form, alerts ? ':scope > [role="alert"]' : 'input[name="code"]', yields);
  });

  /**
   * After a tick the recovery section is open, so its field takes focus, and the alert says the
   * person's own time. With `yields`, whatever else has focus by then keeps it.
   */
  async function moveFocus(form: HTMLElement, target: string, yields: boolean): Promise<void> {
    await tick();
    const active = document.activeElement;
    if (yields && active !== null && active !== document.body) return;
    form.querySelector<HTMLElement>(target)?.focus();
  }

  // Once for each mounted form, however often it renders again.
  let offeredAutofill = false;
  $effect(() => {
    if (offeredAutofill || passkey === undefined || attempt.step !== 'start' || !onPasskey) return;
    offeredAutofill = true;
    untrack(() => void onPasskey('autofill'));
  });

  let passkeyPending = $state(false);
  async function pressPasskey(): Promise<void> {
    if (!onPasskey || passkeyPending) return;
    const result = onPasskey('button');
    if (!(result instanceof Promise)) return;
    passkeyPending = true;
    try {
      await result;
    } finally {
      passkeyPending = false;
    }
  }

  /**
   * The service's address with `returnTo` set in its query: one the address already has is replaced,
   * and everything else in it, relative or not, stays as written.
   */
  function linkAddress(href: string): string {
    if (returnTo === undefined) return href;
    const hash = href.indexOf('#');
    const beforeFragment = hash === -1 ? href : href.slice(0, hash);
    const fragment = hash === -1 ? '' : href.slice(hash);
    const mark = beforeFragment.indexOf('?');
    const path = mark === -1 ? beforeFragment : beforeFragment.slice(0, mark);
    const kept = (mark === -1 ? '' : beforeFragment.slice(mark + 1))
      .split('&')
      .filter((pair) => pair !== '' && !new URLSearchParams(pair).has('returnTo'));
    const query = [...kept, new URLSearchParams({ returnTo }).toString()].join('&');
    return `${path}?${query}${fragment}`;
  }

  // One divider, on the side of the email form where the other methods are.
  const dividerBefore = $derived.by(() => {
    const at = methods.findIndex((method) => method.kind === 'email');
    return at === -1 || methods.length < 2 ? -1 : Math.max(at, 1);
  });
</script>

<svelte:window onpageshow={submission.onpageshow} />

{#snippet hidden(name: string, value: string | undefined)}
  {#if value !== undefined}
    <input type="hidden" {name} {value} />
  {/if}
{/snippet}

{#snippet context()}
  {@render hidden('purpose', attempt.purpose)}
  {@render hidden('returnTo', returnTo)}
{/snippet}

<section
  {...rest}
  bind:this={root}
  class={classNames('cinder-sign-in-form', customClassName)}
  aria-labelledby={`${id}-title`}
>
  <svelte:element
    this={`h${headingLevel}`}
    id={`${id}-title`}
    class="cinder-sign-in-form__title"
    {...mounted ? {} : { [UNHYDRATED_ATTRIBUTE]: '' }}
  >
    {title ?? copy.title}
  </svelte:element>

  {#if formError !== undefined}
    <Alert variant="danger" tabindex={-1}>{formError}</Alert>
  {/if}

  {#if codeStep && email}
    {#if attempt.email !== undefined}
      <p class="cinder-sign-in-form__sent">
        {codeSentLabel}
        <strong class="cinder-sign-in-form__address">{attempt.email}</strong>
      </p>
    {/if}
    <form
      class="cinder-sign-in-form__form"
      method="post"
      action={email.verifyAction}
      onsubmit={submission.onsubmit('verify')}
    >
      {@render context()}
      {@render hidden('email', attempt.email)}
      <PinInput
        id={`${id}-code`}
        name="code"
        length={8}
        label={codeLabel}
        required
        {...codeError === undefined ? {} : { error: codeError }}
      />
      <Button
        type="submit"
        variant="primary"
        fullWidth
        label={verifyLabel ?? copy.verifyLabel}
        loading={submission.isPending('verify')}
        {loadingStatus}
      />
    </form>
    <!-- Forms of their own, so the empty code field never stops these. -->
    <form
      method="post"
      action={email.startAction}
      onsubmit={submission.onsubmit('resend')}
      class="cinder-sign-in-form__form"
    >
      {@render context()}
      {@render hidden('email', attempt.email)}
      <Button
        type="submit"
        variant="secondary"
        fullWidth
        label={resendLabel ?? copy.resendLabel}
        loading={submission.isPending('resend')}
        {loadingStatus}
      />
    </form>
    <form
      method="post"
      action={email.restartAction}
      onsubmit={submission.onsubmit('restart')}
      class="cinder-sign-in-form__form"
    >
      {@render context()}
      {@render hidden('email', attempt.email)}
      <Button
        type="submit"
        variant="ghost"
        fullWidth
        label={changeAddressLabel ?? copy.changeAddressLabel}
        loading={submission.isPending('restart')}
        {loadingStatus}
      />
    </form>
  {:else}
    {#each methods as method, index (method.kind === 'oauth' ? `oauth:${method.name}` : method.kind)}
      {#if index === dividerBefore}
        <Divider>{dividerLabel}</Divider>
      {/if}
      {#if method.kind === 'email'}
        <form
          class="cinder-sign-in-form__form"
          method="post"
          action={method.startAction}
          onsubmit={submission.onsubmit('email')}
        >
          {@render context()}
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            autocomplete="username webauthn"
            label={emailLabel}
            required
            bind:value={address}
            {...mounted ? {} : { [UNHYDRATED_ATTRIBUTE]: '' }}
          />
          <Button
            type="submit"
            variant="primary"
            fullWidth
            label={emailSubmitLabel ?? copy.emailSubmitLabel}
            loading={submission.isPending('email')}
            {loadingStatus}
          />
        </form>
      {:else if method.kind === 'passkey'}
        <Button
          variant={email ? 'secondary' : 'primary'}
          fullWidth
          label={passkeyLabel ?? copy.passkeyLabel}
          disabled={!mounted || !onPasskey}
          loading={passkeyPending}
          {loadingStatus}
          onclick={pressPasskey}
        >
          {#snippet leadingIcon()}
            <KeyRound size={16} />
          {/snippet}
        </Button>
      {:else if method.kind === 'oauth'}
        {#if providerIcon}
          <Button
            variant="secondary"
            fullWidth
            href={linkAddress(method.href)}
            label={(oauthLabel ?? copy.oauthLabel)(method.label)}
          >
            {#snippet leadingIcon()}
              {@render providerIcon(method)}
            {/snippet}
          </Button>
        {:else}
          <Button
            variant="secondary"
            fullWidth
            href={linkAddress(method.href)}
            label={(oauthLabel ?? copy.oauthLabel)(method.label)}
          />
        {/if}
      {:else}
        {#snippet recoveryForm(action: string)}
          <form
            class="cinder-sign-in-form__form"
            method="post"
            {action}
            onsubmit={submission.onsubmit('recovery')}
          >
            {@render hidden('returnTo', returnTo)}
            <Input
              id={`${id}-recovery`}
              name="code"
              variant="code"
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              label={recoveryCodeLabel}
              required
              bind:value={recoveryCode}
              {...mounted ? {} : { [UNHYDRATED_ATTRIBUTE]: '' }}
              {...recoveryError === undefined ? {} : { error: recoveryError }}
            />
            <Button
              type="submit"
              variant={methods.length === 1 ? 'primary' : 'secondary'}
              fullWidth
              label={recoverySubmitLabel ?? copy.recoverySubmitLabel}
              loading={submission.isPending('recovery')}
              {loadingStatus}
            />
          </form>
        {/snippet}
        {#if methods.length === 1}
          {@render recoveryForm(method.action)}
        {:else}
          <Collapsible
            variant="disclosure"
            chevron="start"
            trigger={recoveryTriggerLabel}
            open={recoveryError !== undefined}
          >
            {@render recoveryForm(method.action)}
          </Collapsible>
        {/if}
      {/if}
    {/each}
  {/if}
</section>
