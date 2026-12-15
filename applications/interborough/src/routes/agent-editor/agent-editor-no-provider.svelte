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
   * Connect a provider that returns to this form once a provider is connected (row 42c). The
   * card does not add a line saying the form does not work: no form is drawn. The steps to set one up by hand follow,
   * for a person who would rather edit the files; a host that keeps its keys in its deployment has
   * no Connect a provider, so the steps are all it shows.
   *
   * Only the Connect button is the state's action, which Cinder lays out as a row of buttons
   * (COR-2415). The two lines and the numbered steps are the state's children, which Cinder draws
   * under the action in reading order: the description, Connect a provider, "Or set it up by hand:",
   * then the steps.
   */
  import { Button, CodeBlock, EmptyState } from '@lostgradient/cinder';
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
    /** Leaves the form: given on a phone, where Cancel sits beside the state's own action. */
    onCancel?: (() => void) | undefined;
  }

  let { paths, onReload, reloading, onCancel }: Props = $props();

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

<EmptyState
  kind="first-use"
  title={copy.title}
  headingLevel={2}
  description={copy.description}
  {...canConnect || onCancel !== undefined ? { action: connectAction } : {}}
  class="weft-no-provider"
  data-testid="agent-no-provider"
>
  {#snippet icon()}
    <Plug size={20} aria-hidden="true" />
  {/snippet}
  {#if canConnect}
    <p class="weft-no-provider__text">{copy.byHand}</p>
  {/if}
  {@render steps()}
</EmptyState>

<!-- The action is the one button; the lines and the steps are the state's details under it. A host
     that keeps its keys in its deployment has no Connect a provider, so it has no action either. -->
{#snippet connectAction()}
  {#if canConnect}
    <Button
      variant="primary"
      href={router.href(connectPath)}
      data-testid="agent-connect-provider"
      label={copy.connectAction}
    />
  {/if}
  {#if onCancel !== undefined}
    <Button variant="secondary" onclick={onCancel} label={AGENT_EDITOR_COPY.cancelAction} />
  {/if}
{/snippet}

{#snippet steps()}
  <ol class="weft-no-provider__steps">
    <li>
      <p class="weft-no-provider__text">{copy.configurationStep}</p>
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
      <Button
        variant="secondary"
        class="weft-no-provider__reload"
        disabled={reloading}
        onclick={onReload}
        label={copy.reload}
      />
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
    /* Padded on both sides, so the list's centre is the details' centre. */
    padding-inline: var(--cinder-space-6);
    text-align: start;
  }

  /* The steps read from the start edge, but the one button among them sits on the stack's centre
   * line, like every other action in a centred empty state (COR-3141). */
  .weft-no-provider__steps > li > :global(.weft-no-provider__reload) {
    display: flex;
    inline-size: fit-content;
    margin-inline: auto;
  }

  .weft-no-provider__text {
    margin: 0 0 var(--cinder-space-2);
  }
</style>
