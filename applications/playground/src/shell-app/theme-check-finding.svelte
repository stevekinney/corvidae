<script lang="ts">
  /*
   * One finding: its rule, the measured and required values, the tokens, context and scene it
   * came from, the exceptions and untested areas, and a button that selects the exact editor
   * and preview state. `actions` renders the finding's fix control (COR-487). The row itself
   * takes programmatic focus (never tab order) so a fix or an undo can land on it.
   */
  import { Button } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';

  import { describeContexts } from './theme-check-grouping.ts';
  import { ruleById } from './theme-check-rules.ts';
  import type { ReportRecord } from './theme-check-types.ts';
  import type { ThemeContextId } from './theme-draft-types.ts';

  type Props = {
    record: ReportRecord;
    /** Every context the same finding holds in; the record's own context when omitted. */
    contexts?: readonly ThemeContextId[] | undefined;
    onshow: (record: ReportRecord) => void;
    actions?: Snippet<[ReportRecord]> | undefined;
  };
  let { record, contexts, onshow, actions }: Props = $props();

  const rule = $derived(ruleById(record.ruleId));
  const scene = $derived(record.scenes[0]);
  const format = (value: number | null): string =>
    value === null ? 'not measured' : value.toFixed(3);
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
  <p class="finding__title" id={titleId}>
    <strong>{rule.title}</strong>
    <span class="finding__context">{contextLabel}</span>
  </p>
  <p class="finding__message">{record.message}</p>
  <!-- The sentence above says what is wrong in plain words; the exact numbers, tokens and scope
       are a tap away for whoever wants them (owner decision, 2026-12-15). -->
  <details class="finding__notes" data-testid="finding-details">
    <summary>Details</summary>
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
        <dd>{record.tokenPaths.length === 0 ? 'none' : record.tokenPaths.join(', ')}</dd>
      </div>
      <div>
        <dt>Scene</dt>
        <dd>
          {#if scene}
            {scene.sceneId}, {scene.state} state, on {scene.background}
          {:else}
            no reference scene
          {/if}
        </dd>
      </div>
      <div>
        <dt>Source revision</dt>
        <dd>{record.sourceRevision}</dd>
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
  </details>
  <div class="finding__actions" role="group" aria-label={`Actions for ${heading}`}>
    <Button
      label="Show in editor"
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
    padding: 10px 0;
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
  .finding__context {
    margin-inline-start: 0.75ch;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .finding__message,
  .finding__details,
  .finding__notes {
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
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
  .finding__notes ul {
    margin: 2px 0 6px;
    padding-inline-start: 1.25rem;
  }
  .finding__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    gap: 8px;
  }
</style>
