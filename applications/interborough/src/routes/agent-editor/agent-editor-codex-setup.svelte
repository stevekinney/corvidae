<script lang="ts">
  /**
   * What the editor says about an agent whose payer Codex isn't using (COR-3265): "Codex needs
   * setup" as a warning, the host's own sentence, and a link to where Codex gets its account. It
   * stands in place of a saved agent's form, and above the form of a copy, which can still be saved.
   */
  import { Alert, Button } from '@lostgradient/cinder';

  import { AGENT_EDITOR_COPY } from '~/src/application/copy/agents.ts';
  import { router } from '~/src/lib/router.svelte.ts';

  interface Props {
    /** What is missing, in the host's words. */
    message: string;
    /** The form is a copy of that agent, which can be saved before Codex is set up. */
    copy?: boolean;
  }

  let { message, copy = false }: Props = $props();

  const words = AGENT_EDITOR_COPY.codexSetup;
</script>

<Alert variant="warning" heading={words.title} data-testid="agent-codex-setup">
  {copy ? `${message} ${words.copy}` : message}
  {#snippet actions()}
    <Button variant="secondary" size="sm" href={router.href('/settings/models')}>
      {words.action}
    </Button>
  {/snippet}
</Alert>
