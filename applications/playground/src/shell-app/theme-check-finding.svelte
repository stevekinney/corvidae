<script lang="ts">
  /*
   * One finding: a sample of the two colors as they are drawn, what is wrong in a sentence, and the
   * color mode and rule. The measured and required values, the tokens and scene it came from, the
   * exceptions and untested areas are under Details. A button selects the exact editor and
   * preview state. `actions` renders the finding's fix control (COR-487). The row itself
   * takes programmatic focus (never tab order) so a fix or an undo can land on it.
   */
  import { Button, Collapsible } from '@lostgradient/cinder';
  import { CONTRAST_PAIRINGS } from '@lostgradient/cinder/tokens/runtime';
  import type { Snippet } from 'svelte';

  import { showIcon } from './theme-action-icons.svelte';
  import { describeContexts } from './theme-check-grouping.ts';
  import { ruleById } from './theme-check-rules.ts';
  import type { ReportRecord, StackEntry } from './theme-check-types.ts';
  import type { ThemeContextId } from './theme-draft-types.ts';

  type Props = {
    record: ReportRecord;
    /** Every context the same finding holds in; the record's own context when omitted. */
    contexts?: readonly ThemeContextId[] | undefined;
    /** The same token failing against other colors: named here, and answered by the same fix. */
    others?: readonly ReportRecord[];
    /** Off where the rule's name already heads the list. */
    titled?: boolean;
    onshow: (record: ReportRecord) => void;
    actions?: Snippet<[ReportRecord]> | undefined;
  };
  let { record, contexts, others = [], titled = true, onshow, actions }: Props = $props();

  const pairNames = new Map(CONTRAST_PAIRINGS.map(({ id, description }) => [id, description]));
  const nameOf = (other: ReportRecord): string =>
    pairNames.get(other.pairingId ?? '') ?? other.message;

  const rule = $derived(ruleById(record.ruleId));
  const scene = $derived(record.scenes[0]);
  const format = (value: number | null): string =>
    value === null
      ? 'not measured'
      : record.unit === 'lc'
        ? `Lc ${value.toFixed(1)}`
        : value.toFixed(3);
  /** One layer of the pair as CSS, from the exact sRGB color the check measured. */
  const layer = (role: StackEntry['role']): string | undefined => {
    const entry = record.stack.find((candidate) => candidate.role === role);
    if (entry === undefined) return undefined;
    const { r, g, b, alpha } = entry.rgb;
    return `rgb(${r * 255} ${g * 255} ${b * 255} / ${alpha})`;
  };
  const sample = $derived(
    record.unit === 'ratio' && record.stack.length > 0
      ? { ink: layer('foreground'), page: layer('background'), under: layer('backdrop') }
      : null,
  );
  const contextLabel = $derived(describeContexts(contexts ?? [record.context]));
  const heading = $derived(`${rule.title} (${contextLabel})`);
  const titleId = $derived(`finding-title-${record.id.replaceAll(/[^\w-]/g, '-')}`);
</script>

<li
  class="finding"
  data-testid="finding"
  data-finding-id={record.id}
  data-severity={record.severity}
  tabindex="-1"
  aria-labelledby={`${titleId}`}
>
  <div class="finding__lead">
    {#if sample !== null}
      <!-- The pair itself: letters for text, a dot for a control or an indicator. -->
      <span
        class="finding__sample"
        style:--_ink={sample.ink}
        style:--_page={sample.page}
        style:--_under={sample.under ?? 'transparent'}
        aria-hidden="true"
        data-testid="finding-sample"
      >
        {#if record.classification === 'non-text-indicator'}<span class="finding__dot"
          ></span>{:else}Aa{/if}
      </span>
    {/if}
    <div class="finding__words">
      <!-- A contrast finding says where in its own sentence; other findings say it below. -->
      <p class="finding__message">
        {record.pairingId === null
          ? record.message
          : `${record.message.replace(/\.$/, '')} in ${contextLabel}.`}
      </p>
      <p class="finding__title" id={titleId}>
        <span class="finding__context" class:sr-only={record.pairingId !== null}
          >{contextLabel}</span
        >
        {#if titled}<span>{rule.title}</span>{/if}
      </p>
    </div>
  </div>
  {#if others.length > 0}
    <div class="finding__others" data-testid="finding-others">
      <p>Also affected:</p>
      <ul>
        {#each others as other (other.id)}
          <li>
            <span>{nameOf(other)}</span>
            {#if other.measured !== null && other.unit === 'ratio'}
              <span class="finding__ratio">{other.measured.toFixed(2)}:1</span>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
  <!-- The sentence above says what is wrong in plain words; the exact numbers, tokens and scope
       are a tap away for whoever wants them (owner decision, 2026-12-15). -->
  <Collapsible
    lazy
    class="finding__notes"
    labelClass="finding__notes-label"
    variant="flat"
    trigger="Details"
    data-testid="finding-details"
  >
    <dl class="finding__details">
      <div>
        <dt>Measured</dt>
        <dd>{format(record.measured)}{record.unit === 'ratio' ? ':1' : ''}</dd>
      </div>
      <div>
        <dt>Required</dt>
        <dd>
          {record.required === null ? 'no threshold' : format(record.required)}{record.unit ===
            'ratio' && record.required !== null
            ? ':1'
            : ''}
        </dd>
      </div>
      <div>
        <dt>Tokens</dt>
        <dd class="finding__tokens">
          {#each record.tokenPaths as path (path)}<code>{path}</code>{:else}none{/each}
        </dd>
      </div>
      <div>
        <dt>Scene</dt>
        <dd>
          {#if scene}
            <code>{scene.sceneId}</code>, {scene.state} state, on {scene.background}
          {:else}
            no reference scene
          {/if}
        </dd>
      </div>
    </dl>
    {#if record.exceptions.length > 0}
      <p>Exceptions</p>
      <ul>
        {#each record.exceptions as exception (exception)}
          <li>{exception}</li>
        {/each}
      </ul>
    {/if}
    {#if record.untested.length > 0}
      <p>Not tested</p>
      <ul>
        {#each record.untested as area (area)}
          <li>{area}</li>
        {/each}
      </ul>
    {/if}
  </Collapsible>
  <div class="finding__actions" role="group" aria-label={`Actions for ${heading}`}>
    <Button
      label="Show in editor"
      leadingIcon={showIcon}
      variant="secondary"
      size="sm"
      aria-label={`Show in editor: ${rule.title}, ${contextLabel}`}
      onclick={() => onshow(record)}
    />
    {#if actions}
      {@render actions(record)}
    {/if}
  </div>
</li>

<style>
  .finding {
    display: grid;
    gap: 6px;
    padding: 12px 0;
    border-block-start: 1px solid var(--cinder-border-muted);
    list-style: none;
  }
  .finding:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow:
      0 0 0 var(--cinder-ring-offset) var(--cinder-ring-offset-color),
      0 0 0 calc(var(--cinder-ring-offset) + var(--cinder-ring-width)) var(--cinder-ring-color);
  }
  @media (forced-colors: active) {
    .finding:focus-visible {
      outline: var(--cinder-ring-width) solid Highlight;
      outline-offset: 3px;
    }
  }
  p {
    margin: 0;
  }
  .finding__lead {
    display: flex;
    align-items: start;
    gap: 12px;
  }
  /* At the end, so the words share one edge with everything under them. */
  .finding__sample {
    display: grid;
    order: 1;
    flex: none;
    place-items: center;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
    background:
      linear-gradient(var(--_page), var(--_page)), linear-gradient(var(--_under), var(--_under));
    color: var(--_ink);
    font-size: var(--cinder-text-md);
    font-weight: var(--cinder-font-semibold);
  }
  .finding__dot {
    inline-size: 1rem;
    block-size: 1rem;
    border-radius: var(--cinder-radius-full);
    background: var(--_ink);
  }
  .finding__words {
    display: grid;
    flex: 1;
    gap: 2px;
    min-width: 0;
  }
  .finding__title {
    display: flex;
    flex-wrap: wrap;
    gap: 0 1.5ch;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .finding__context {
    font-weight: var(--cinder-font-medium);
  }
  /* Still names the finding's row, without saying the mode twice on screen. */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .finding__message {
    overflow-wrap: anywhere;
  }
  .finding__details,
  .finding :global(.finding__notes) {
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  .finding :global(.finding__notes-label) {
    color: var(--cinder-text-muted);
    font-weight: var(--cinder-font-normal);
  }
  .finding__tokens {
    display: flex;
    flex-wrap: wrap;
    gap: 0 1ch;
  }
  code {
    font-size: var(--cinder-text-code);
  }
  .finding__details {
    display: grid;
    gap: 2px;
    margin: 0;
  }
  .finding__details div {
    display: flex;
    flex-wrap: wrap;
    gap: 0 1ch;
  }
  dt {
    color: var(--cinder-text-muted);
  }
  dt::after {
    content: ':';
  }
  dd {
    margin: 0;
  }
  .finding ul {
    margin: 2px 0 6px;
    padding-inline-start: 1.25rem;
  }
  .finding__others {
    font-size: var(--cinder-text-sm);
  }
  .finding__others p {
    color: var(--cinder-text-muted);
  }
  .finding .finding__others ul {
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
  }
  .finding__others li {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding-block: 2px;
  }
  .finding__ratio {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .finding__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    gap: 8px;
  }
</style>
