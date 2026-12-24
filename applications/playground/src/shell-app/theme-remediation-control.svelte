<script lang="ts">
  /*
   * The fix control for one finding or diagnostic (COR-487). Nothing is computed until the
   * author asks. The proposal opens in place with focus on its heading, shows everything
   * that will change, and has one Apply. When no candidate exists it explains the specific
   * blocking constraints, offers a restore only if that restore passed the same check, and
   * otherwise gives a precise manual instruction and no button. There is no "Fix all".
   */
  import { Button } from '@lostgradient/cinder';
  import { fixIcon, resetIcon } from './theme-action-icons.svelte';
  import { untrack } from 'svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { applyProposal, staleReason } from './theme-remediation-apply.ts';
  import { sourcePathOf } from './theme-token-edit.ts';
  import type { RemediationFailure, RemediationProposal } from './theme-remediation-proposal.ts';
  import type { RemediationSubject } from './theme-remediation-subject.ts';
  import ThemeRemediationView from './theme-remediation-view.svelte';

  type Props = {
    controller: ThemeBuilderController;
    subject: RemediationSubject;
    /** Gamut and algorithm inputs the proposal was computed for; a change drops it. */
    inputsKey: string;
    /** Called after a successful Apply with the finding id and the announcement. */
    onfixed: (id: string, message: string) => void;
  };
  let { controller, subject, inputsKey, onfixed }: Props = $props();

  let proposal = $state.raw<RemediationProposal | null>(null);
  let failure = $state.raw<RemediationFailure | null>(null);
  let busy = $state(false);
  let problem = $state<string | null>(null);
  let wrapper: HTMLElement | undefined = $state();
  let headingNode: HTMLElement | null = null;

  const shown = $derived(proposal ?? failure?.restore ?? null);
  const stale = $derived(shown === null ? null : staleReason(shown, controller.draft));

  // Any change to the gamut target or the subject drops what was computed for the old one. The
  // subject object is rebuilt on every render of its parent; only its identity (id) matters.
  const subjectId = $derived(subject.id);
  $effect(() => {
    void inputsKey;
    void subjectId;
    untrack(() => reset());
  });

  function reset(): void {
    proposal = null;
    failure = null;
    problem = null;
  }

  /**
   * Focus the result's heading and scroll the whole result (the reason, the proposal, Apply) to
   * the top of the panel: focusing alone scrolls in only the heading, which can leave everything
   * that follows it below the fold.
   */
  function focusHeading(): void {
    queueMicrotask(() => {
      headingNode?.focus({ preventScroll: true });
      // The finding the result answers stays in view above it.
      (wrapper?.closest('li') ?? wrapper)?.scrollIntoView({ block: 'start' });
    });
  }

  function focusTrigger(): void {
    queueMicrotask(() => wrapper?.querySelector<HTMLElement>('button')?.focus());
  }

  async function propose(): Promise<void> {
    busy = true;
    problem = null;
    const result = await subject.propose();
    busy = false;
    if (result.ok) {
      proposal = result.proposal;
      failure = null;
    } else {
      proposal = null;
      failure = result;
    }
    controller.announcement = result.ok
      ? `${result.proposal.label} proposal ready. Review the changes, then apply.`
      : result.message;
    focusHeading();
  }

  async function apply(): Promise<void> {
    const target = shown;
    if (target === null || busy) return;
    busy = true;
    const outcome = await applyProposal(controller, target, () => subject.recompute(target));
    busy = false;
    if (!outcome.ok) {
      problem = outcome.message;
      controller.announcement = outcome.message;
      return;
    }
    reset();
    onfixed(subject.id, outcome.message);
  }

  /** Cinder's colors back for the family the finding sits in; one step Undo takes back. */
  async function resetFamily(family: { name: string; paths: readonly string[] }): Promise<void> {
    const envelope = controller.draft?.envelope;
    if (envelope === undefined || busy) return;
    busy = true;
    const label = `Reset the ${family.name} colors`;
    const outcome = await controller.reset(
      { kind: 'fields', paths: family.paths.map((path) => sourcePathOf(envelope, path)) },
      label,
    );
    busy = false;
    if (!outcome.ok) {
      problem = outcome.message;
      controller.announcement = outcome.message;
      return;
    }
    reset();
    onfixed(subject.id, `${label} to Cinder’s. Undo brings yours back.`);
  }

  function cancel(): void {
    reset();
    controller.announcement = 'Cancelled. Nothing changed.';
    focusTrigger();
  }
</script>

<div
  class="remediation"
  bind:this={wrapper}
  data-testid="remediation"
  data-open={shown !== null || failure !== null || undefined}
  aria-busy={busy}
>
  {#if shown === null && failure === null && subject.available !== false}
    <Button
      label={subject.buttonLabel}
      leadingIcon={fixIcon}
      variant="secondary"
      size="sm"
      aria-label={subject.buttonName}
      loading={busy}
      loadingStatus="Preparing a fix…"
      onclick={() => void propose()}
    />
    {#if busy}
      <!-- The button announces it; this says it to everyone watching the spinner. -->
      <span class="remediation__status" aria-hidden="true">Looking for a color that passes…</span>
    {/if}
  {/if}

  {#if failure !== null}
    <section
      class="blocked"
      aria-labelledby={`${subject.id}-blocked`}
      data-testid="remediation-blocked"
    >
      <h4
        id={`${subject.id}-blocked`}
        class="blocked__title"
        tabindex="-1"
        {@attach (node) => {
          headingNode = node;
        }}
      >
        No automatic fix
      </h4>
      <p class="blocked__message" data-testid="remediation-reason">{failure.message}</p>
      {#if failure.blockers.length > 0}
        <ul class="blocked__list" aria-label="Blocking constraints">
          {#each failure.blockers as blocker (blocker)}
            <li>{blocker}</li>
          {/each}
        </ul>
      {/if}
      {#if failure.restore === null && failure.family !== undefined}
        <!-- The repair in plain words first: the family's colors no longer go together, and
             Cinder's family does (UX audit A2). Editing by hand stays below as the other way. -->
        <p class="blocked__message" data-testid="remediation-family">
          The {failure.family.name} colors you set no longer go together. Going back to Cinder’s
          {failure.family.name} colors fixes this; Undo brings yours back. Or set your
          {failure.family.name} color again: its Apply fits every {failure.family.name} color to the checks.
        </p>
        <div>
          <Button
            label={`Reset the ${failure.family.name} colors`}
            leadingIcon={resetIcon}
            variant="secondary"
            size="sm"
            disabled={busy}
            onclick={() => failure?.family !== undefined && void resetFamily(failure.family)}
          />
        </div>
      {/if}
      {#if failure.restore === null && failure.manual !== null}
        <p class="blocked__message" data-testid="remediation-manual">{failure.manual}</p>
      {/if}
      {#if failure.restore === null}
        <Button label="Close" variant="secondary" size="sm" onclick={cancel} />
      {/if}
    </section>
  {/if}

  {#if shown !== null}
    <ThemeRemediationView
      proposal={shown}
      idBase={`remediation-${subject.id.replaceAll(/[^\w-]/g, '-')}`}
      {stale}
      {busy}
      onapply={() => void apply()}
      oncancel={cancel}
      heading={failure === null
        ? (node) => {
            headingNode = node;
          }
        : undefined}
    />
  {/if}
  {#if problem !== null}
    <p class="problem" role="alert" data-testid="remediation-problem">{problem}</p>
  {/if}
</div>

<style>
  .remediation {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  /* A proposal or a blocked note takes the whole actions row. The proposal sizes its tables
     from its own width, so it has no width of its own to claim a share of the row with. The
     rule reads this component's own state: a `:has()` naming the child view's element is
     scoped away by Svelte and never matched. */
  .remediation[data-open] {
    flex: 1 1 100%;
  }
  .remediation__status {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .blocked {
    display: grid;
    gap: 6px;
    padding: 10px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }
  .blocked__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
  }
  .blocked__title:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow:
      0 0 0 var(--cinder-ring-offset) var(--cinder-ring-offset-color),
      0 0 0 calc(var(--cinder-ring-offset) + var(--cinder-ring-width)) var(--cinder-ring-color);
  }
  @media (forced-colors: active) {
    .blocked__title:focus-visible {
      outline: var(--cinder-ring-width) solid Highlight;
      outline-offset: 3px;
    }
  }
  .blocked__message,
  .problem {
    margin: 0;
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  .blocked__list {
    margin: 0;
    padding-inline-start: 1.25rem;
    font-size: var(--cinder-text-sm);
  }
  .problem {
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
  }
</style>
