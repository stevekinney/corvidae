<script lang="ts" module>
  import { AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
  import { agentFaultOf } from '~/src/lib/agent-definitions.ts';
  import type { AccessFailure, AgentAccessState } from './agent-access-state.svelte.ts';

  const copy = AGENT_PAGE_COPY.access;

  /** Why the host refused a change, or `undefined` for a failure that its row's own line says all of. */
  function reasonOf({ refusal }: AccessFailure): string | undefined {
    if (refusal === undefined) return undefined;
    const fault = agentFaultOf(refusal.error);
    if (fault.kind === 'stale') {
      return refusal.several ? copy.changesElsewhere : copy.changedElsewhere;
    }
    if (fault.kind === 'forbidden') return copy.forbidden;
    return fault.kind === 'rejected' ? fault.message : undefined;
  }

  /** What a failed change says: what its row went back to, and why the host refused it. */
  export function failureWords(failure: AccessFailure): string {
    const { save } = failure;
    const line = save === undefined ? undefined : copy.failed(save.subject, save.restored);
    return [line, reasonOf(failure)].filter((part) => part !== undefined).join(' ');
  }
</script>

<script lang="ts">
  /**
   * The line under a row of the Access tab whose change was not saved (row 39k): what it went back
   * to with Try again, and why the host refused it. The reason stands at the last change that went
   * back, comes into view there, and stays until the next change (COR-3748). A change refused
   * because the agent was saved somewhere else has no Try again: the table shows another state now,
   * and the person chooses over that one.
   */
  import type { Attachment } from 'svelte/attachments';

  interface Props {
    /** The tab's state, which is told that the reason shows at its row. */
    form: AgentAccessState;
    failure: AccessFailure;
  }

  let { form, failure }: Props = $props();

  const save = $derived(failure.save);
  const refused = $derived(failure.refusal !== undefined);

  $effect(() => (refused ? form.showRefusal() : undefined));

  /**
   * Brings the reason into view where it opens, and keeps it there while the table is filled again
   * around it, until the person acts.
   */
  const inView: Attachment<HTMLElement> = (element) => {
    const show = (): void => element.scrollIntoView?.({ block: 'nearest' });
    show();
    const acted = new AbortController();
    const { signal } = acted;
    const observer = new ResizeObserver(show);
    observer.observe(element.closest('.ib-agent-access') ?? element);
    signal.addEventListener('abort', () => observer.disconnect());
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
      document.addEventListener(type, () => acted.abort(), { passive: true, signal });
    }
    return () => acted.abort();
  };
</script>

<p
  class="ib-access-failure"
  role="alert"
  tabindex="-1"
  data-refused={refused ? '' : undefined}
  {@attach refused && inView}
>
  {failureWords(failure)}
  {#if save !== undefined}
    <button type="button" class="ib-access-failure__retry" data-changes onclick={save.retry}
      >{copy.retry}</button
    >
  {/if}
</p>
