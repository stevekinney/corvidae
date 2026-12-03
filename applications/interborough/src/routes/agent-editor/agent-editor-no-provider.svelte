<script lang="ts">
  /**
   * What the agent editor shows instead of its form when the model catalog is empty. An agent runs
   * on a model and the catalog is what the host's configured providers offer, so with no provider
   * nothing the form could ask for would save. The application cannot add a provider (that is the
   * host's configuration file and a secret, both read once at start), so the state gives the
   * configuration file's location in a copy control, from `/host/paths`, and what to do after. Where
   * or how a key is stored is never said: no secret reference renders (owner, 2026-11-19).
   *
   * Where a key can be saved from Settings › Models, the state is the card the New agent board
   * draws (rows 42a, 42b): a plug in an accent disc, "No model provider yet", what to do, a primary
   * Connect a provider that returns to this form once a provider is connected (row 42c), and the
   * line saying nothing else on the form works until then. The steps to set one up by hand follow,
   * for a person who would rather edit the files; a host that keeps its keys in its deployment has
   * no Connect a provider, so the steps are all it shows.
   *
   * Only the Connect button is the state's action, which Cinder lays out as a row of buttons
   * (COR-2415). The two lines and the numbered steps are the state's children, which Cinder draws
   * under the action in reading order: the description, Connect a provider, the line under it, "Or
   * set it up by hand:", then the steps.
   */
  import { Button, CodeBlock, CopyableValue, EmptyState } from '@lostgradient/cinder';
  import { Plug } from '@lucide/svelte';

  import { AGENT_EDITOR_COPY } from '~/src/application/copy/agents.ts';
  import type { HostPaths } from '~/src/lib/host-paths.ts';
  import { connectProviderPath } from '~/src/lib/provider-return.ts';
  import { router } from '~/src/lib/router.svelte.ts';

  interface Props {
    /** Where the host keeps its configuration and secrets, or `undefined` when it did not say. */
    paths: HostPaths | undefined;
    /** Asks the Bureau again, so a provider added since shows its models. */
    onReload: () => void;
    /** The catalog is being read again. */
    reloading: boolean;
    /** The loading Model field this state replaced held focus (row 42u). */
    takesFocus: boolean;
  }

  let { paths, onReload, reloading, takesFocus }: Props = $props();

  const stateId = $props.id();
  const connectId = `${stateId}-connect`;
  /** Focus is handed on for good once the host's paths say whether Connect a provider stays. */
  let handedOn = false;

  /**
   * Gives the replaced field's focus to Connect a provider, or to the state where there is none.
   * Until the host answers, the button may yet go, so the state holds focus. Focus the person has
   * since moved elsewhere is left alone.
   */
  $effect(() => {
    const settled = paths !== undefined;
    if (!takesFocus || handedOn) return;
    const state = document.getElementById(stateId);
    const active = document.activeElement;
    handedOn = settled || (active !== document.body && active !== state);
    if (active !== document.body && active !== state) return;
    const connect = settled ? document.getElementById(connectId) : null;
    // The state is taller than a screen, so focusing it must not scroll the heading away.
    if (connect === null) state?.focus({ preventScroll: true });
    else connect.focus();
  });

  /** The steps name where each thing lives, so a host that keeps its state in a bucket says so. */
  const copy = $derived(
    paths?.mode === 'remote'
      ? { ...AGENT_EDITOR_COPY.noProvider, ...AGENT_EDITOR_COPY.remote.noProvider }
      : AGENT_EDITOR_COPY.noProvider,
  );

  /**
   * Whether a key can be saved from Settings › Models: a host that keeps its keys in its
   * deployment refuses it, and then the steps below are the only way.
   */
  const canConnect = $derived(paths?.locked.providerKeys === undefined);
  const connectPath = $derived(connectProviderPath(router.pathname));

  /** The first provider the host offers, as the example plugin the snippet enables. */
  const snippet = $derived.by(() => {
    const example = paths?.providers[0]?.name;
    return example === undefined
      ? undefined
      : JSON.stringify({ plugins: { [example]: { enabled: true } } }, null, 2);
  });
</script>

<!-- Focusable by script, for the focus the loading Model field held where there is no Connect. -->
<EmptyState
  id={stateId}
  tabindex={-1}
  kind="first-use"
  title={copy.title}
  headingLevel={2}
  description={copy.description}
  {...canConnect ? { action: connectAction } : {}}
  class="weft-no-provider"
  data-testid="agent-no-provider"
>
  {#snippet icon()}
    <Plug size={20} aria-hidden="true" />
  {/snippet}
  {#if canConnect}
    <p class="weft-no-provider__text" data-testid="agent-no-provider-blocked">{copy.blocked}</p>
    <p class="weft-no-provider__text">{copy.byHand}</p>
  {/if}
  {@render steps()}
</EmptyState>

<!-- The action is the one button; the lines and the steps are the state's details under it. A host
     that keeps its keys in its deployment has no Connect a provider, so it has no action either. -->
{#snippet connectAction()}
  <Button
    id={connectId}
    variant="primary"
    href={router.href(connectPath)}
    data-testid="agent-connect-provider"
    label={copy.connectAction}
  />
{/snippet}

{#snippet steps()}
  <ol class="weft-no-provider__steps">
    <li>
      <p class="weft-no-provider__text">{copy.configurationStep}</p>
      {#if paths !== undefined}
        <!-- A host path is shown only inside a copy control (owner, 2026-11-19). -->
        <p class="weft-no-provider__path">
          <CopyableValue
            value={paths.configurationFile}
            label={copy.copyConfigurationFile}
            data-testid="provider-configuration-file"
          />
        </p>
      {/if}
      {#if snippet !== undefined}
        <CodeBlock code={snippet} language="json" copyable highlight={false} />
      {/if}
    </li>
    <li>
      <!-- Where or how a key is stored never renders (owner, 2026-11-19): no secret reference. -->
      <p class="weft-no-provider__text">{copy.secretStep}</p>
    </li>
    <li>
      <p class="weft-no-provider__text">{copy.restartStep}</p>
      <Button variant="secondary" disabled={reloading} onclick={onReload} label={copy.reload} />
    </li>
  </ol>
{/snippet}

<style>
  /* The state itself is Cinder's one layout (owner report, 2026-11-19); only its steps are styled here. */

  .weft-no-provider__steps {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    margin: 0;
    padding-inline-start: var(--cinder-space-6);
    text-align: start;
  }

  .weft-no-provider__text {
    margin: 0 0 var(--cinder-space-2);
  }

  .weft-no-provider__path {
    margin: 0 0 var(--cinder-space-2);
    overflow-wrap: anywhere;
  }
</style>
