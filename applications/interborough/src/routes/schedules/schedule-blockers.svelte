<script lang="ts">
  /**
   * Why a schedule will not start, as flat rows of reasons under the sentence that says what it runs
   * (COR-2018, `ScheduleDetail`, "Never run, and why it won't start"): the workflow comes first
   * because a schedule whose workflow can't load can't run whatever the provider, then the missing
   * provider. A reason that has somewhere to be fixed carries its link at the right, and a chat the
   * schedule can't go on in carries the button that gives it a new one. Run now's
   * description is this list, so a person who finds the button off hears the same reasons.
   */
  import { Button, Link, Tooltip } from '@lostgradient/cinder';
  import { TriangleAlert } from '@lucide/svelte';

  import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { workflowEditPath } from '~/src/lib/workflow-type-paths.ts';
  import type { RowBlocker } from './schedule-row-model.ts';

  interface Props {
    /** Every reason, in the order they are said. */
    blockers: readonly RowBlocker[];
    /** Where a workflow's problem is, by the workflow's type: "order-refund.json, line 12". */
    problems: ReadonlyMap<string, string>;
    /** The element id Run now names as its description. */
    id: string;
    /** Moves the schedule to a new chat, for one that can't go on in its own. */
    onNewChat?: (() => void) | undefined;
    /** Whether the move is being written. */
    newChatPending?: boolean;
    /** Whether another write is going, which this one waits for. */
    newChatWaits?: boolean;
    /** Whether the person may only read schedules, which turns the move off and says why. */
    readOnly?: boolean;
  }

  let {
    blockers,
    problems,
    id,
    onNewChat,
    newChatPending = false,
    newChatWaits = false,
    readOnly = false,
  }: Props = $props();

  const copy = SCHEDULE_COPY.detail.runs.blockers;
</script>

<ul {id} class="ib-schedule__blockers" aria-label={copy.label} data-testid="schedule-blockers">
  {#each blockers as blocker (blocker.kind)}
    <li class="ib-schedule__blocker" data-kind={blocker.kind}>
      <span
        class="ib-schedule__blocker-glyph"
        data-tone={blocker.kind === 'provider' || blocker.kind === 'chat' ? 'warning' : 'danger'}
        aria-hidden="true"><TriangleAlert size={16} /></span
      >
      <span class="ib-schedule__blocker-text">
        {#if blocker.kind === 'provider'}
          {copy.provider}
        {:else if blocker.kind === 'chat'}
          <strong class="ib-schedule__blocker-title"
            >{SCHEDULE_COPY.chatCauses[blocker.cause]}</strong
          >
        {:else}
          <strong class="ib-schedule__blocker-title" data-tone="danger"
            >{blocker.kind === 'cannot-load'
              ? copy.cannotLoad(blocker.label)
              : copy.deleted(blocker.workflowType)}</strong
          >
          {#if blocker.kind === 'cannot-load'}
            <code class="ib-identifier ib-schedule__blocker-where"
              >{problems.get(blocker.workflowType) ?? blocker.workflowType}</code
            >
          {/if}
        {/if}
      </span>
      {#if blocker.kind === 'cannot-load'}
        <Link href={router.href(workflowEditPath(blocker.workflowType))}>{copy.openWorkflow}</Link>
      {:else if blocker.kind === 'provider'}
        <Link href={router.href(copy.providersPath)}>{copy.connectProvider}</Link>
      {:else if blocker.kind === 'chat' && onNewChat !== undefined}
        <!-- A button, not a link: it changes the schedule and leads nowhere. It is never `disabled`,
             which would drop the focus of the person who pressed it, or hide why it is off. -->
        <div class="ib-schedule__blocker-action">
          <!-- A tooltip without text shows nothing and describes nothing. It opens below, because the
               reason stands above the button on a phone. -->
          <Tooltip text={readOnly ? copy.newChatReadOnly : ''} placement="bottom">
            <Button
              data-changes
              variant="secondary"
              size="sm"
              loading={newChatPending}
              loadingStatus={copy.newChatPending}
              {...readOnly || newChatWaits ? { 'aria-disabled': 'true' } : {}}
              onclick={() => {
                if (!readOnly && !newChatWaits) onNewChat();
              }}>{copy.newChat}</Button
            >
          </Tooltip>
        </div>
      {/if}
    </li>
  {/each}
</ul>
