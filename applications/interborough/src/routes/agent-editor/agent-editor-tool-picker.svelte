<script lang="ts">
  /** The new agent's draft picker for the tools it may call and skills it may read about. */
  import {
    Button,
    Checkbox,
    Collapsible,
    Drawer,
    EmptyState,
    SearchField,
    Skeleton,
  } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
  import { listSkills } from '~/src/lib/bureau-skills.ts';
  import type { Skill } from '~/src/lib/bureau-skills.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { groupByOrigin, matchesSearch, type ToolGroup } from '~/src/lib/tool-sources.ts';
  import {
    asksWord,
    matchesSkillFilter,
    riskLabel,
    skillHeading,
    skillKey,
    tierOf,
    toolHeading,
  } from '~/src/routes/capabilities/capability-presentation.ts';
  import type { AgentEditorState } from './agent-editor-state.svelte.ts';
  import { AGENT_EDITOR_TOOL_PICKER_COPY } from './agent-editor-tool-picker-copy.ts';
  import AgentEditorToolRow from './agent-editor-tool-row.svelte';

  interface Props {
    editor: AgentEditorState;
    open: boolean;
  }

  let { editor, open = $bindable() }: Props = $props();

  const editorCopy = AGENT_EDITOR_COPY;
  const copy = editorCopy.toolPicker;
  const accessCopy = AGENT_PAGE_COPY.access;
  const { title, searchLabel } = AGENT_EDITOR_TOOL_PICKER_COPY;

  let search = $state('');
  let selected = $state<readonly string[]>([]);
  let wasOpen = false;
  const matches = $derived(editor.toolChoices.filter((tool) => matchesSearch(tool, search)));
  const groups = $derived.by(() => pickerGroups(groupByOrigin(matches)));
  const skills = createQuery(
    () => ({
      queryKey: queryKeys.skills.list(),
      queryFn: ({ signal }) => listSkills({ signal }),
      enabled: false,
      retry: false,
    }),
    undefined,
  );
  const matchingSkills: readonly Skill[] = $derived(
    (skills.data ?? []).filter((skill) => matchesSkillFilter(skill, search)),
  );

  $effect(() => {
    if (open && !wasOpen) {
      selected = [...editor.tools];
      search = '';
      toggled = {};
      void skills.refetch();
    }
    wasOpen = open;
  });

  type PickerGroup = {
    readonly key: string;
    readonly label: string;
    readonly tools: ToolGroup['tools'];
  };

  function pickerGroups(sourceGroups: readonly ToolGroup[]): readonly PickerGroup[] {
    const builtIn = sourceGroups
      .filter((group) => group.origin.kind !== 'saved')
      .flatMap((group) => group.tools);
    const saved = sourceGroups
      .filter((group) => group.origin.kind === 'saved')
      .map((group) => ({
        key: group.origin.key,
        label: copy.savedSource(group.origin.sourceId!),
        tools: group.tools,
      }));
    return builtIn.length === 0
      ? saved
      : [{ key: 'built-in', label: 'Built in', tools: builtIn }, ...saved];
  }

  function selectedTool(name: string): boolean {
    return selected.includes(name);
  }

  function chooseTool(name: string, checked: boolean): void {
    selected = checked
      ? selected.includes(name)
        ? selected
        : [...selected, name]
      : selected.filter((tool) => tool !== name);
  }

  function chosenIn(group: PickerGroup): number {
    return group.tools.filter((tool) => selectedTool(tool.name)).length;
  }

  /** A long catalog opens one group, the first; a short one opens them all. A search opens every match. */
  const MANY_TOOLS = 40;
  let toggled = $state<Readonly<Record<string, boolean>>>({});
  function groupOpen(key: string, index: number): boolean {
    return (
      toggled[key] ??
      (search.trim() !== '' || editor.toolChoices.length < MANY_TOOLS || index === 0)
    );
  }

  function done(): void {
    editor.setTools(selected);
    open = false;
  }
</script>

{#snippet drawerTitle()}
  {title}
  <span class="weft-tool-picker__title-count" data-testid="agent-tool-total"
    >{copy.resultCount(editor.toolChoices.length)}</span
  >
{/snippet}

<Drawer
  bind:open
  title={drawerTitle}
  titleText={title}
  size="md"
  onExitComplete={() => (search = '')}
>
  <div class="weft-tool-picker">
    <SearchField
      id="agent-tool-search"
      aria-label={searchLabel}
      placeholder={searchLabel}
      bind:value={search}
    />
    <p class="weft-tool-picker__count" role="status" data-testid="agent-tool-matches">
      {editorCopy.newAgent.toolCount(selected.length, editor.toolChoices.length)} tools chosen
    </p>

    {#if groups.length === 0 && matchingSkills.length === 0 && !skills.isPending && !skills.isFetching}
      <EmptyState
        kind="filtered"
        headingLevel={3}
        title={copy.noMatchesTitle(search.trim())}
        description={copy.noMatchesDescription}
        onClearFilters={() => (search = '')}
        clearFiltersLabel={copy.clearSearch}
      />
    {:else if groups.length > 0}
      {#each groups as group, index (group.key)}
        {#snippet groupHeading()}
          <span class="weft-tool-picker__legend">
            <span>{group.label}</span>
            <span class="weft-tool-picker__group-count"
              >{copy.groupCount(chosenIn(group), group.tools.length)}</span
            >
          </span>
        {/snippet}
        <fieldset class="weft-tool-picker__group" data-group={group.key} aria-label={group.label}>
          <Collapsible
            lazy
            variant="flat"
            trigger={groupHeading}
            triggerClass="weft-tool-picker__group-trigger"
            open={groupOpen(group.key, index)}
            onOpenChange={(next) => (toggled = { ...toggled, [group.key]: next })}
          >
            <ul class="weft-tool-picker__list">
              {#each group.tools as tool (tool.name)}
                <AgentEditorToolRow {tool} standing={editor.standingOf(tool)}>
                  {#snippet lead()}
                    <span class="weft-tool-picker__lead">
                      <Checkbox
                        id={`agent-tool-${tool.name}`}
                        label={toolHeading(tool)}
                        checked={selectedTool(tool.name)}
                        onCheckedChange={(next) => chooseTool(tool.name, next)}
                      />
                      <!-- The identifier once, in monospace, then what the tool does and the level it
                         starts at: muted words with no select, which Access owns (rows 42h to 42j). -->
                      <span class="weft-tool-picker__facts">
                        <code class="weft-tool-picker__identifier" data-testid="agent-picker-name"
                          >{tool.name}</code
                        >
                        <span data-testid="agent-picker-risk">{riskLabel(tierOf(tool))}</span>
                        <span data-testid="agent-picker-asks">{copy.asks(asksWord(tool))}</span>
                      </span>
                    </span>
                  {/snippet}
                </AgentEditorToolRow>
              {/each}
            </ul>
          </Collapsible>
        </fieldset>
      {/each}
    {/if}

    {#if skills.isPending || skills.isFetching}
      <section
        class="weft-tool-picker__group"
        data-group="skills"
        aria-labelledby="agent-picker-skills"
      >
        <h3 class="weft-tool-picker__legend" id="agent-picker-skills">Skills</h3>
        <Skeleton variant="list" rows={3} delay={300} label="Loading skills" />
      </section>
    {:else if matchingSkills.length > 0}
      <section
        class="weft-tool-picker__group"
        data-group="skills"
        aria-labelledby="agent-picker-skills"
      >
        <h3 class="weft-tool-picker__legend" id="agent-picker-skills">
          <span>Skills</span>
          <span class="weft-tool-picker__group-count">{matchingSkills.length}</span>
        </h3>
        <ul class="weft-tool-picker__list">
          {#each matchingSkills as skill (skillKey(skill))}
            <li class="weft-tool-picker__skill" data-skill={skillKey(skill)}>
              <span class="weft-tool-picker__skill-name">
                {skillHeading(skill)} <span class="weft-tool-picker__skill-kind">Skill</span>
              </span>
              <code>{skill.name}</code>
              <span class="weft-tool-picker__skill-description">{skill.description}</span>
              <span class="weft-tool-picker__skill-asks">— {accessCopy.skillAsks}</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  </div>

  {#snippet footer()}
    <Button
      type="button"
      variant="secondary"
      onclick={() => (open = false)}
      label={editorCopy.cancelAction}
    />
    <Button type="button" variant="primary" onclick={done} label={copy.done} />
  {/snippet}
</Drawer>

<style>
  .weft-tool-picker {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
  }

  .weft-tool-picker__count {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  .weft-tool-picker__group {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  .weft-tool-picker__legend {
    display: flex;
    gap: var(--cinder-space-2);
    align-items: baseline;
    margin-block-end: var(--cinder-space-2);
    padding: 0;
    font-weight: var(--cinder-font-medium);
  }

  /* A group's heading stays at the top of the drawer's scroll area while its tools pass under it. */
  .weft-tool-picker__group :global(.weft-tool-picker__group-trigger) {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    background: var(--cinder-surface-raised);
  }

  .weft-tool-picker__title-count {
    margin-inline-start: var(--cinder-space-2);
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-normal);
    color: var(--cinder-text-muted);
  }

  .weft-tool-picker__group-count {
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-normal);
    color: var(--cinder-text-muted);
  }

  .weft-tool-picker__list {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  /* The checkbox with its heading, and under it the identifier, the risk word and the starting level. */
  .weft-tool-picker__lead {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    min-width: 0;
    font-family: var(--cinder-font-sans);
  }

  .weft-tool-picker__facts {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--cinder-space-3);
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  .weft-tool-picker__identifier {
    font-family: var(--cinder-font-mono);
    overflow-wrap: anywhere;
  }

  .weft-tool-picker__skill {
    display: grid;
    gap: var(--cinder-space-1);
    min-width: 0;
  }

  .weft-tool-picker__skill-name {
    font-weight: var(--cinder-font-medium);
  }

  .weft-tool-picker__skill-kind {
    font-weight: var(--cinder-font-normal);
    color: var(--cinder-text-muted);
  }

  .weft-tool-picker__skill-description,
  .weft-tool-picker__skill-asks {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
</style>
