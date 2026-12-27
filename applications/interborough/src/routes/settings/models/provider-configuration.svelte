<script lang="ts">
  /**
   * A provider's plugin configuration inside the Connect and Manage dialogs (COR-2148): the fields
   * the plugin's own schema describes (a `baseURL`, say), drawn by `contributed-configuration-form`
   * straight into the dialog body with no box of their own, and the words for a save that failed
   * and named no field. A value the host refuses is shown at its field. A provider whose plugin takes
   * no settings shows nothing, and one whose schema cannot be drawn says so by name. The draft and
   * the save live in `provider-configuration.svelte.ts`; Connect's draft narrows the schema to its
   * `required` fields (COR-2493), so a provider with none shows nothing there; the dialog's own button saves it.
   */
  import { Alert, Callout, SectionHeading } from '@lostgradient/cinder';

  import { MODELS_COPY } from '~/src/application/copy/models.ts';
  import { PLUGINS_COPY } from '~/src/application/copy/plugins.ts';
  import ContributedConfigurationForm from '~/src/lib/contributed-configuration-form.svelte';
  import type { ProviderConfigurationDraft } from './provider-configuration.svelte.ts';

  interface Props {
    configuration: ProviderConfigurationDraft;
    /** Whether a heading names the settings, which a dialog that also holds the key field wants. */
    heading?: boolean;
  }

  let { configuration, heading = false }: Props = $props();

  const copy = MODELS_COPY.configuration;
  const source = $derived(configuration.source);
  // Derived, so the form is told only when this changes and not whenever the source is read again:
  // a `readOnly` told again reports the stored values over what was typed.
  const operatorOnly = $derived(configuration.operatorOnly);
</script>

{#if source !== undefined && configuration.undrawable}
  <p class="ib-provider-configuration__note" data-testid="provider-configuration-unavailable">
    {copy.unavailable(source.title)}
  </p>
{:else if source !== undefined && configuration.hasFields}
  <section
    class="ib-provider-configuration"
    data-testid="provider-configuration"
    data-has-heading={heading ? '' : undefined}
  >
    {#if heading}
      <SectionHeading level={4} title={copy.heading} />
    {/if}
    {#if configuration.refused}
      <Alert variant="danger" data-testid="provider-configuration-refused">
        <p class="ib-provider-configuration__failure">{PLUGINS_COPY.operatorRefused}</p>
      </Alert>
    {:else if configuration.operatorOnly}
      <Alert variant="info" data-testid="provider-configuration-operator-only">
        <p class="ib-provider-configuration__failure">{PLUGINS_COPY.operatorOnly}</p>
      </Alert>
    {/if}
    <!-- The form takes its value once, so it is made again when it turns read only. -->
    {#key operatorOnly}
      <ContributedConfigurationForm
        kindId={configuration.kindId}
        schema={configuration.drawnSchema}
        value={configuration.shown}
        issues={configuration.issues}
        variant="setting-rows"
        readOnly={operatorOnly}
        onChange={(next) => configuration.change(next)}
      />
    {/key}
    {#if configuration.failure !== ''}
      <Callout variant="danger" data-testid="provider-configuration-failed">
        <p class="ib-provider-configuration__failure">{configuration.failure}</p>
      </Callout>
    {/if}
  </section>
{/if}

<style>
  .ib-provider-configuration {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-width: 0;
  }

  /* The key field sits before Settings in Connect. Keep that boundary larger than the heading's
     own gap to its first setting, at desktop and phone widths alike. */
  .ib-provider-configuration[data-has-heading] {
    gap: var(--cinder-space-2);
  }

  .ib-provider-configuration__note {
    margin: 0;
    color: var(--cinder-text-muted);
  }

  .ib-provider-configuration__failure {
    margin: 0;
    overflow-wrap: anywhere;
  }
</style>
