<script lang="ts">
  import { activateResource } from '@lostgradient/backchannel-svelte';
  import {
    Alert,
    Button,
    Card,
    Checkbox,
    CheckboxGroup,
    Collapsible,
    ConfirmDialog,
    CopyableValue,
    CopyButton,
    DataList,
    DatePicker,
    DescriptionList,
    EmptyState,
    ErrorState,
    Input,
    RelativeTime,
    SectionHeading,
    Select,
    Skeleton,
    StatusDot,
    VisuallyHidden,
  } from '@lostgradient/cinder';
  import { onDestroy, tick, type Snippet } from 'svelte';
  import { get, type Readable } from 'svelte/store';
  import { firstOfEach } from './first-of-each.ts';
  import {
    endsAt,
    isFault,
    keyState,
    nextEnd,
    orderKeys,
    scopeParts,
    targetNames,
  } from './key-presentation.ts';
  import {
    getApiKeySettingsHost,
    useApiKeysIssue,
    useApiKeysList,
    useApiKeysRevoke,
    useApiKeysRotate,
  } from './svelte.ts';

  let {
    showHeading = true,
    emptyIcon,
  }: {
    showHeading?: boolean;
    /** The host page's own icon for the no-keys state, drawn in the empty state's disc. */
    emptyIcon?: Snippet;
  } = $props();

  const id = $props.id();
  const host = getApiKeySettingsHost();
  const list = useApiKeysList(host, () => ({}));
  const issue = useApiKeysIssue(host);
  const rotate = useApiKeysRotate(host);
  const revoke = useApiKeysRevoke(host);

  const longestTimer = 2_147_483_647;
  let now = $state(Date.now());
  $effect(() => {
    // A key left on screen changes state by itself, so read the clock again when the next one ends.
    const next = nextEnd(list.data?.keys ?? [], now);
    if (next === undefined) return;
    const delay = Math.min(Math.max(next - Date.now(), 0), longestTimer);
    const timer = setTimeout(() => {
      now = Date.now();
    }, delay);
    return () => clearTimeout(timer);
  });

  const keys = $derived(
    orderKeys(
      firstOfEach(list.data?.keys ?? [], (key) => key.id),
      now,
    ),
  );
  const targets = $derived(
    // An empty subject is no target, and is what the form's "Choose a target" stands for.
    firstOfEach(list.data?.targets ?? [], (target) => target.subject).filter(
      (target) => target.subject !== '',
    ),
  );
  const names = $derived(targetNames(targets));
  /** The server rotates a key only once, and only while it works, whatever a host's policy says. */
  const canRotate = (key: (typeof keys)[number]) =>
    key.actions.includes('rotate') && keyState(key, now) === 'Active';
  const view = $derived.by(() => {
    // What the caller may no longer manage is taken off the screen, not left from an earlier read.
    if (isFault(list.initialError, 'Forbidden') || isFault(list.refreshError, 'Forbidden'))
      return 'refused';
    if (list.initialError) return 'failed';
    return list.data ? 'ready' : 'loading';
  });
  // Filled after the region is on the page, so a screen reader hears the text arrive.
  let announcement = $state('');
  $effect(() => {
    announcement = view === 'loading' ? 'Loading API keys' : '';
  });

  let label = $state('');
  let chosen = $state('');
  let scopes = $state<string[]>([]);
  let expiresAt = $state<string | undefined>();
  let problems = $state<{ label?: string; scopes?: string | undefined; expiresAt?: string }>({});
  const subject = $derived(chosen || (targets.length === 1 ? (targets[0]?.subject ?? '') : ''));
  const available = $derived(
    firstOfEach(targets.find((target) => target.subject === subject)?.scopes ?? []),
  );

  /** The new secret, held here alone until its panel closes. */
  let issued = $state<{ id: string; label: string; secret: string; oldKeyEndsAt?: number }>();
  let copyFailed = $state(false);
  /** Where a secret is being made: `form`, or the ID of the key being rotated. */
  let making = $state<string>();
  let revoking = $state<string>();
  /** What the question on screen is about. It stays after the answer, while the dialog leaves. */
  let question = $state<{
    action: 'rotate' | 'revoke';
    id: string;
    label: string;
    description: string;
  }>();
  let asking = $state(false);
  /** What went wrong, and where to say it: `form`, or the ID of a key. */
  let failure = $state<{ at: string; text: string }>();
  const failurePlace = $derived.by(() => {
    if (failure === undefined) return undefined;
    return failure.at === 'form' || keys.some((key) => key.id === failure?.at)
      ? failure.at
      : 'page';
  });

  let root = $state<HTMLElement>();
  let panel = $state<HTMLElement>();
  let listRegion = $state<HTMLElement>();
  let trouble = $state<HTMLElement>();
  let form = $state<HTMLFormElement>();

  /**
   * Where focus was before the list or its loading changed the page: a key's row, or the page. A
   * change can take the focused control away, such as "Try again" or a revoked key's buttons.
   */
  let held: Element | undefined;
  $effect.pre(() => {
    void view;
    void keys;
    const active = document.activeElement;
    if (active && root?.contains(active)) held = active.closest('.key-row') ?? root;
  });
  $effect(() => {
    void keys;
    if (view === 'loading' || held === undefined) return;
    const was = held;
    held = undefined;
    if (document.activeElement !== document.body) return;
    const place =
      was instanceof HTMLElement && was !== root && was.isConnected
        ? was
        : (listRegion ?? trouble?.querySelector('button') ?? trouble);
    place?.focus();
  });
  const rows = new Map<string, HTMLElement>();
  const trackRow = (key: string) => (element: HTMLElement) => {
    rows.set(key, element);
    return () => {
      if (rows.get(key) === element) rows.delete(key);
    };
  };

  let destroyed = false;
  const gone = () => destroyed || host.disposed;
  onDestroy(() => {
    destroyed = true;
    issued = undefined;
  });

  type Command<Input, Output> = {
    fault: Readable<'unknown' | undefined>;
    mutateAsync: (input: Input) => Promise<Output>;
    reconcile: (read: string, input: unknown) => Promise<unknown>;
  };

  /** Reads the list after a command whose outcome isn't known. Says whether that settled it. */
  async function settle<Input, Output>(command: Command<Input, Output>): Promise<boolean> {
    try {
      const metadata = await command.reconcile('api.keys.list', {});
      if (!host.disposed) host.cache.setQueryData(host.key('api.keys.list', {}), metadata);
      return true;
    } catch {
      // The list's own read says on the page that it is refused or out of date.
      if (!gone()) await list.refresh().catch(() => undefined);
      return false;
    }
  }

  /** What may have happened when a command's answer was lost. Empty when the answer was a refusal. */
  const doubts = new Map<unknown, string>();

  /** Sends one command. A failure is said at `at`, after which the list is read once more. */
  async function attempt<Input, Output>(
    command: Command<Input, Output>,
    input: Input,
    at: string,
    words: { refused: string; uncertain: string; conflict?: string },
  ): Promise<Output | undefined> {
    failure = undefined;
    // An earlier outcome that was never settled holds back the next command. One that is in doubt
    // does so until the person has seen the list it is settled by.
    if (get(command.fault) !== undefined) {
      // A page mounted again over the same host has the doubt and not the words.
      const doubt = doubts.get(command) ?? 'An earlier change may or may not have gone through.';
      const settled = await settle(command);
      if (gone()) return undefined;
      if (!settled || doubt) {
        const next = settled
          ? 'The list is up to date now, so check it before you try again.'
          : 'The list has to load before you try again.';
        failure = { at, text: `${doubt} ${next}`.trim() };
        return undefined;
      }
    }
    try {
      const result = await command.mutateAsync(input);
      return gone() ? undefined : result;
    } catch (error) {
      if (gone()) return undefined;
      const known = isFault(error, 'Forbidden')
        ? words.refused
        : isFault(error, 'Conflict')
          ? words.conflict
          : undefined;
      doubts.set(command, known === undefined ? words.uncertain : '');
      failure = { at, text: known ?? `${words.uncertain} Check the list before you try again.` };
      await settle(command);
      return undefined;
    }
  }

  async function show(secret: NonNullable<typeof issued>) {
    copyFailed = false;
    issued = secret;
    await tick();
    panel?.focus();
  }

  async function close() {
    const closed = issued;
    issued = undefined;
    await tick();
    (rows.get(closed?.id ?? '') ?? listRegion)?.focus();
  }

  async function submit() {
    if (making !== undefined || issued !== undefined || !subject) return;
    const name = label.trim();
    const granted = available.filter((scope) => scopes.includes(scope));
    const expiry = expiresAt ? new Date(expiresAt).getTime() : undefined;
    problems = {
      ...(name ? {} : { label: 'Give the key a name.' }),
      ...(granted.length
        ? {}
        : { scopes: 'Choose at least one permission. A key without one can’t do anything.' }),
      ...(expiry === undefined || expiry > Date.now()
        ? {}
        : { expiresAt: 'Choose a time in the future.' }),
    };
    if (Object.keys(problems).length > 0) {
      await tick();
      form?.querySelector<HTMLElement>('input[aria-invalid="true"], fieldset input')?.focus();
      return;
    }
    making = 'form';
    const result = await attempt(
      issue,
      {
        label: name,
        subject,
        scopes: granted,
        ...(expiry === undefined ? {} : { expiresAt: expiry }),
      },
      'form',
      {
        refused: 'You’re not allowed to issue this key.',
        uncertain: `“${name}” may or may not have been issued.`,
      },
    );
    making = undefined;
    if (!result) return;
    label = '';
    scopes = [];
    expiresAt = undefined;
    await show({ id: result.id, label: name, secret: result.secret });
  }

  async function rotateKey(key: { id: string; label: string }) {
    if (making !== undefined || issued !== undefined) return;
    const { id: old, label: name } = key;
    making = old;
    const result = await attempt(rotate, { id: old }, old, {
      refused: 'You’re not allowed to rotate this key.',
      uncertain: `“${name}” may or may not have been rotated.`,
      conflict: 'This key wasn’t rotated. It was rotated before, or it no longer works.',
    });
    making = undefined;
    if (result)
      await show({
        id: result.id,
        label: name,
        secret: result.secret,
        oldKeyEndsAt: result.retiresAt,
      });
  }

  async function revokeKey(key: { id: string; label: string }) {
    if (revoking !== undefined) return;
    revoking = key.id;
    const result = await attempt(revoke, { id: key.id }, key.id, {
      refused: 'You’re not allowed to revoke this key.',
      uncertain: `“${key.label}” may or may not have been revoked.`,
    });
    if (result) await list.refresh().catch(() => undefined);
    revoking = undefined;
  }

  function ask(action: 'rotate' | 'revoke', key: (typeof keys)[number]) {
    const state = keyState(key, now);
    // A rotated key and its replacement share a name, so the question says which one it means.
    const which =
      keys.filter((entry) => entry.label === key.label).length > 1
        ? `More than one key has this name. This one is ${state.toLowerCase()}. `
        : '';
    const consequence =
      action === 'rotate'
        ? 'You’ll get a new secret. The old key stops working soon after, and you can’t undo this.'
        : state === 'Expired' || state === 'Revoked'
          ? 'This key no longer works. Revoking it only marks it as revoked, and you can’t undo this.'
          : 'Whatever uses this key stops working right away. You can’t undo this.';
    question = { action, id: key.id, label: key.label, description: which + consequence };
    asking = true;
  }

  function answer() {
    if (!asking || !question) return;
    asking = false;
    void (question.action === 'rotate' ? rotateKey(question) : revokeKey(question));
  }

  /** Takes a person to the first field, clear of the window's edges and a host's fixed bars. */
  function goToForm() {
    const field = form?.querySelector<HTMLElement>('input');
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
  }
</script>

{#snippet problem(at: string)}
  {#if failure && failurePlace === at}<Alert variant="danger">{failure.text}</Alert>{/if}
{/snippet}

<section class="api-key-settings" bind:this={root} {@attach activateResource(list)}>
  <VisuallyHidden role="status">{announcement}</VisuallyHidden>
  <div class="key-page">
    {#if showHeading}<h1>API keys</h1>{/if}

    {#if issued}
      {const title = $derived(`New API key: ${issued.label}`)}
      <section class="key-secret" aria-label={title} tabindex="-1" bind:this={panel}>
        <Card edge="border">
          <div class="key-stack">
            <SectionHeading {title} description="Copy this secret now. It’s shown only once." />
            <code class="key-secret-value">{issued.secret}</code>
            {#if copyFailed}
              <p class="key-problem">
                The secret wasn’t copied. Select it above and copy it yourself.
              </p>
            {/if}
            {#if issued.oldKeyEndsAt !== undefined}
              <p>
                The old key works until
                <RelativeTime date={issued.oldKeyEndsAt} format="absolute" inSentence />.
              </p>
            {/if}
            <div class="key-secret-actions">
              <CopyButton
                value={issued.secret}
                label="Copy secret"
                copiedLabel="Secret copied"
                onError={() => {
                  copyFailed = true;
                }}
                onCopiedChange={(copied) => {
                  if (copied) copyFailed = false;
                }}>Copy secret</CopyButton
              >
              <!-- Quieter than Copy, which is the thing to press here. -->
              <Button size="sm" variant="ghost" flush onclick={() => void close()}
                >Close and discard the secret</Button
              >
            </div>
          </div>
        </Card>
      </section>
    {/if}

    {@render problem('page')}

    {#if view === 'refused' || view === 'failed'}
      <div tabindex="-1" bind:this={trouble}>
        {#if view === 'refused'}
          <ErrorState
            headingLevel={2}
            title="You can’t manage API keys"
            description="Your account isn’t allowed to see or change keys here."
          />
        {:else}
          <ErrorState
            headingLevel={2}
            title="The API keys didn’t load"
            description="Check your connection, then try again."
            onRetry={() => {
              // Safari gives a clicked button no focus, so say that it belongs here.
              held = root;
              void list.refresh().catch(() => undefined);
            }}
          />
        {/if}
      </div>
    {:else if view === 'ready'}
      <div class="key-columns">
        <section class="key-issued" aria-label="Issued keys" tabindex="-1" bind:this={listRegion}>
          {#if list.refreshError}
            <Alert variant="warning"
              >The list couldn’t be refreshed, so it may be out of date.</Alert
            >
          {/if}
          {#if keys.length === 0}
            <!-- Alone: a heading above it would say the same thing twice. -->
            <EmptyState
              kind="first-use"
              headingLevel={2}
              title="No keys yet"
              description="Issue a key with the form on this page. It’s listed here with what it may do and when it was last used."
              {...emptyIcon === undefined ? {} : { icon: emptyIcon }}
            />
          {:else}
            <SectionHeading title="Issued keys">
              {#snippet actions()}
                <Button size="xs" class="key-jump" onclick={goToForm}>Issue a key</Button>
              {/snippet}
            </SectionHeading>
            {#if issued && keys.some(canRotate)}
              <p id="{id}-rotate-reason" class="key-reason">
                To rotate a key, close the new secret above first.
              </p>
            {/if}
            <DataList items={keys} key={(key) => key.id} class="key-list" aria-label="Issued keys">
              {#snippet children(key)}
                {const state = $derived(keyState(key, now))}
                {const end = $derived(endsAt(key))}
                <li class="key-row" tabindex="-1" {@attach trackRow(key.id)}>
                  <div class="key-name">
                    <span class="key-label">{key.label}</span>
                    <span class="key-state">
                      <StatusDot
                        status={state === 'Active'
                          ? 'success'
                          : state === 'Retiring'
                            ? 'warning'
                            : 'neutral'}
                        label={state}
                      />
                      {#if state === 'Retiring' && end !== undefined}
                        <span>until <RelativeTime date={end} format="absolute" inSentence /></span>
                      {:else if key.revokedAt !== undefined}
                        <RelativeTime date={key.revokedAt} format="absolute" inSentence />
                      {/if}
                    </span>
                  </div>
                  <DescriptionList
                    class="key-facts"
                    variant="facts"
                    divided={false}
                    items={[
                      { term: 'Permissions', definition: permissions },
                      { term: 'Target', definition: names.get(key.subject) ?? key.subject },
                      { term: 'Last used', definition: lastUse },
                      // A retiring key says when it ends beside its name.
                      ...(state === 'Retiring' ? [] : [{ term: 'Expires', definition: expiry }]),
                    ]}
                  />
                  {#if canRotate(key) || key.actions.includes('revoke')}
                    <div class="key-actions">
                      {#if canRotate(key)}
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`Rotate ${key.label}`}
                          loading={making === key.id}
                          loadingStatus="Rotating the key"
                          aria-disabled={issued || (making !== undefined && making !== key.id)
                            ? 'true'
                            : undefined}
                          aria-describedby={issued ? `${id}-rotate-reason` : undefined}
                          onclick={() => ask('rotate', key)}>Rotate</Button
                        >
                      {/if}
                      {#if key.actions.includes('revoke')}
                        <Button
                          size="sm"
                          variant="ghost-danger"
                          flush={!canRotate(key)}
                          aria-label={`Revoke ${key.label}`}
                          loading={revoking === key.id}
                          loadingStatus="Revoking the key"
                          aria-disabled={revoking !== undefined && revoking !== key.id
                            ? 'true'
                            : undefined}
                          onclick={() => ask('revoke', key)}>Revoke</Button
                        >
                      {/if}
                    </div>
                  {/if}
                  <div class="key-id">
                    <Collapsible
                      trigger="Key ID"
                      variant="disclosure"
                      chevron="start"
                      lazy
                      triggerAriaLabel={`Key ID of ${key.label}`}
                    >
                      <CopyableValue
                        value={key.id}
                        label="Copy key ID"
                        copiedLabel="Key ID copied"
                      />
                    </Collapsible>
                  </div>
                  {@render problem(key.id)}
                </li>

                {#snippet permissions()}
                  {#if key.scopes.length === 0}None{:else}
                    <span class="key-scopes">
                      {#each firstOfEach(key.scopes) as scope (scope)}<code
                          >{#each scopeParts(scope) as part, index (index)}{part}<wbr
                            />{/each}</code
                        >{' '}{/each}
                    </span>
                  {/if}
                {/snippet}
                {#snippet expiry()}
                  {#if end === undefined}Never{:else}
                    <RelativeTime date={end} format="absolute" />
                  {/if}
                {/snippet}
                {#snippet lastUse()}
                  {#if key.lastUsedAt === undefined}Never{:else}
                    <RelativeTime date={key.lastUsedAt} />
                  {/if}
                {/snippet}
              {/snippet}
            </DataList>
          {/if}
        </section>

        <section class="key-new" aria-label="Issue a key">
          <Card>
            <div class="key-stack">
              <SectionHeading title="Issue a key" />
              <form
                class="key-form"
                bind:this={form}
                onsubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <Input
                  id="api-key-label"
                  label="Label"
                  bind:value={label}
                  required
                  {...problems.label === undefined ? {} : { error: problems.label }}
                />
                <Select
                  id="api-key-target"
                  label="Target"
                  disabled={targets.length === 0}
                  bind:value={
                    () => subject,
                    (value) => {
                      chosen = value ?? '';
                    }
                  }
                  options={[
                    ...(targets.length === 1
                      ? []
                      : [
                          {
                            value: '',
                            label: targets.length ? 'Choose a target' : 'No targets available',
                          },
                        ]),
                    ...targets.map((target) => ({
                      value: target.subject,
                      label: names.get(target.subject) ?? target.subject,
                    })),
                  ]}
                  onchange={() => {
                    scopes = [];
                  }}
                  required
                />
                {#if available.length}
                  <CheckboxGroup
                    class="key-form-wide"
                    label="Permissions"
                    required
                    {...problems.scopes === undefined ? {} : { error: problems.scopes }}
                  >
                    {#each available as scope (scope)}
                      <Checkbox
                        label={scope}
                        checked={scopes.includes(scope)}
                        onCheckedChange={(checked) => {
                          scopes = checked
                            ? [...scopes, scope]
                            : scopes.filter((entry) => entry !== scope);
                          if (checked) problems = { ...problems, scopes: undefined };
                        }}
                      />
                    {/each}
                  </CheckboxGroup>
                {:else if subject}
                  <p class="key-form-wide key-problem">
                    This target has no permissions to give, so it can’t have a key.
                  </p>
                {/if}
                <DatePicker
                  id="api-key-expires-at"
                  label="Expires at"
                  granularity="minute"
                  placeholder="Pick a date and time"
                  description="Optional. Leave empty for a key that does not expire."
                  bind:value={expiresAt}
                  {...problems.expiresAt === undefined ? {} : { error: problems.expiresAt }}
                />
                {#if failurePlace === 'form'}
                  <div class="key-form-wide">{@render problem('form')}</div>
                {/if}
                {#if issued}
                  <p id="{id}-issue-reason" class="key-form-wide key-reason">
                    To issue another key, close the new secret above first.
                  </p>
                {/if}
                <Button
                  type="submit"
                  variant="primary"
                  loading={making === 'form'}
                  loadingStatus="Issuing the key"
                  aria-disabled={issued || (making !== undefined && making !== 'form')
                    ? 'true'
                    : undefined}
                  aria-describedby={issued ? `${id}-issue-reason` : undefined}>Issue key</Button
                >
              </form>
            </div>
          </Card>
        </section>
      </div>
    {:else}
      <!-- The page's own columns and rows, so what loads takes the place of what stood for it. -->
      <div class="key-columns key-loading" aria-hidden="true">
        <div class="key-issued">
          <Skeleton width="8rem" height="1.5rem" />
          {#each { length: 3 } as _, index (index)}
            <div class="key-row">
              <Skeleton width="12rem" height="1.25rem" />
              <Skeleton lines={2} />
            </div>
          {/each}
        </div>
        <Card><Skeleton variant="form" rows={4} /></Card>
      </div>
    {/if}
  </div>

  <ConfirmDialog
    open={asking}
    title={`${question?.action === 'rotate' ? 'Rotate' : 'Revoke'} ${question?.label ?? ''}`}
    description={question?.description ?? ''}
    confirmLabel={question?.action === 'rotate' ? 'Rotate key' : 'Revoke key'}
    destructive={question?.action !== 'rotate'}
    onCancel={() => {
      asking = false;
    }}
    onConfirm={answer}
    onExitComplete={() => {
      // The dialog gives focus back to the row as it goes, which can be after the secret came.
      if (question?.action === 'rotate') panel?.focus();
    }}
  />
</section>

<style>
  .api-key-settings {
    container: key-page / inline-size;
    max-inline-size: 80rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .key-page,
  .key-columns,
  .key-issued {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-6);
  }

  .key-columns {
    gap: var(--cinder-space-8);
  }

  .key-issued {
    container: key-list / inline-size;
    gap: var(--cinder-space-2);
    align-content: start;
  }

  .key-stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-4);
  }

  p,
  h1 {
    margin: 0;
  }

  /* A secret is read and copied by eye as well, so it wraps whole and one click selects all of it. */
  .key-secret-value {
    padding: var(--cinder-space-3);
    border-radius: var(--cinder-radius-control);
    background: var(--cinder-surface-inset);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    user-select: all;
  }

  /* One under the other on a phone, from the same edge. */
  .key-secret-actions {
    display: flex;
    flex-direction: column;
    align-items: start;
    gap: var(--cinder-space-3);
  }

  @container key-page (width >= 28rem) {
    .key-secret-actions {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
    }

    .key-secret-actions > :global(button) {
      margin-inline-start: 0;
    }
  }

  .key-reason,
  .key-problem {
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  .key-problem {
    color: var(--cinder-status-danger-text);
  }

  .key-row {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-2) var(--cinder-space-4);
    padding-block: var(--cinder-space-4);
  }

  /* DataList's own hairline between rows, which it draws only for StackedListItem. */
  .key-row:not(:last-child)::after {
    content: '';
    position: absolute;
    inset-block-end: 0;
    inset-inline: 0;
    border-block-end: var(--cinder-border-width) solid var(--cinder-border-muted);
    pointer-events: none;
  }

  .key-name,
  .key-state {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--cinder-space-1) var(--cinder-space-3);
  }

  .key-state {
    gap: var(--cinder-space-1-5);
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  .key-label {
    font-weight: var(--cinder-font-semibold);
  }

  /* As many columns in every row, so a row with one fact fewer still lines up with the others. */
  .key-row :global(.key-facts) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding-block: 0;
  }

  .key-issued > :global(.cinder-alert) {
    margin-block-end: var(--cinder-space-4);
  }

  /* The key's own label is the one strong thing in its row. */
  .key-row :global(.key-facts dt),
  .key-id :global(summary .cinder-_label-text) {
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-normal);
  }

  /* A full date is wider than a phone's column. */
  .key-row :global(time) {
    white-space: normal;
  }

  .key-scopes {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-1) var(--cinder-space-3);
  }

  .key-scopes code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
  }

  /* The buttons keep their own height beside a name that wraps. */
  .key-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    align-content: start;
    gap: var(--cinder-space-2);
  }

  .key-form {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    gap: var(--cinder-space-4);
  }

  .key-form > :global(button[type='submit']) {
    justify-self: end;
    grid-column: 1 / -1;
  }

  @container key-list (width >= 36rem) {
    .key-row {
      grid-template-columns: minmax(0, 1fr) auto;
    }

    /* Global, because the facts and an alert are drawn by other components. */
    .key-row > :global(*) {
      grid-column: 1 / -1;
    }

    .key-row > .key-name {
      grid-column: 1;
    }

    .key-row > .key-actions {
      grid-column: 2;
      grid-row: 1;
    }

    /* Here the buttons end a line, and a lone Revoke lines up with the ones in other rows. */
    .key-actions > :global(button) {
      margin-inline-start: 0;
    }

    .key-row :global(.key-facts) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }

  @container key-page (width >= 36rem) and (width < 56rem) {
    .key-form {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .key-form > :global(.key-form-wide) {
      grid-column: 1 / -1;
    }
  }

  @container key-page (width >= 56rem) {
    .key-columns {
      grid-template-columns: minmax(0, 1fr) 22rem;
      align-items: start;
    }

    /* The form is beside the list here, so nothing needs to lead to it. */
    .key-issued :global(.key-jump) {
      display: none;
    }
  }
</style>
