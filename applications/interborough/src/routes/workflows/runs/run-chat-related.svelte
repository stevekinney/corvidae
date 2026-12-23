<script lang="ts">
  /**
   * Related runs in the Details rail of a run the Bureau holds as a task and the workflow engine
   * does not: the other runs of the same chat, a few, each a link to its page with its status and
   * when it started. A chat with no other run says so. A run the engine holds has its own related
   * runs (`run-related.svelte`), the ones it started and the ones started alongside it.
   */
  import { Section } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import { TASK_COPY } from '~/src/application/copy/tasks.ts';
  import { listAllTasks, type TaskView } from '~/src/lib/bureau-tasks.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import { rowTime } from '~/src/lib/format/clock.ts';
  import { router, workflowDetailPath } from '~/src/lib/router.svelte.ts';
  import StatusLabel from '~/src/lib/status-label.svelte';
  import { taskStatusWord } from '~/src/lib/status.ts';
  import { otherRunsOfChat } from './run-chat-related.ts';

  interface RunChatRelatedProps {
    /** The run the page shows, which is not listed among its own relatives. */
    runId: string;
    /** The chat's identifier: the tasks of that session are the related runs. */
    contextId: string;
    /** What each run is called: the chat's title, when the page has read it. */
    title?: string | undefined;
  }

  let { runId, contextId, title }: RunChatRelatedProps = $props();

  const tasks = createQuery(
    () => ({
      queryKey: ['bureau-tasks', 'related-chat', contextId] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => listAllTasks({ contextId }, { signal }),
      enabled: contextId !== '',
      retry: false,
    }),
    undefined,
  );
  const others = $derived(otherRunsOfChat(runId, tasks.data ?? []));

  function pathOf(task: TaskView): string {
    return workflowDetailPath(task.id);
  }
</script>

{#if tasks.isSuccess}
  <Section title={RUN_DETAIL_COPY.related.heading} data-section="related-chat">
    {#if others.length === 0}
      <p class="ib-run__note">{RUN_DETAIL_COPY.related.noneInChat}</p>
    {:else}
      <ul class="ib-run-related__list">
        {#each others as task (task.id)}
          {@const path = pathOf(task)}
          <li>
            {#snippet link()}
              <a href={router.href(path)}
                >{title === undefined || title === '' ? TASK_COPY.runTitle : title}</a
              >
            {/snippet}
            {#snippet fact(text: string, index: number)}
              {#if index === 0}<StatusLabel word={taskStatusWord(task.status)} />{:else}{text}{/if}
            {/snippet}
            <RowFacts
              first={link}
              facts={[taskStatusWord(task.status), rowTime(Date.parse(task.createdAt), Date.now())]}
              {fact}
            />
          </li>
        {/each}
      </ul>
    {/if}
  </Section>
{/if}
