<!--
  A drawn `Select` or a `Combobox` picker in a form of its own for each of `unhydrated-lists.cases.ts`
  (COR-3717).

  `twins` draws one named and one unnamed field inside text set in another way: the unnamed list is
  drawn outside the page as every list was, so it says what the named one must look like.

  Each callback, and each value the owner is given, is written to `data-reports` on the body.
-->
<script lang="ts">
  import { Combobox, Select } from '@lostgradient/cinder';

  import { CASES, type ListCase, type ListComponent } from './unhydrated-lists.cases.ts';

  let { twins }: { twins?: ListComponent } = $props();

  const cases = $derived<ListCase[]>(
    twins
      ? ['named', 'unnamed'].map((id) => ({
          id,
          component: twins,
          value: 'option-40',
          count: 50,
        }))
      : CASES,
  );

  const values = $state<Record<string, string>>(
    Object.fromEntries([...CASES].map((each) => [each.id, each.value])),
  );
  values['named'] = 'option-40';
  values['unnamed'] = 'option-40';

  function report(what: string, value: string): void {
    document.body.dataset['reports'] = `${document.body.dataset['reports'] ?? ''}${what}:${value} `;
  }

  const optionsOf = (count = 5) =>
    Array.from({ length: count }, (_, index) => ({
      value: `option-${index + 1}`,
      label: `Option ${index + 1}`,
      ...(index === 1 ? { disabled: true, description: 'Not available today.' } : {}),
    }));

  const answered = (answer: ListCase['answer'], next: string) => {
    report('request', next);
    if (answer === 'refuse') return 'option-1';
    return answer === 'replace' ? 'option-5' : undefined;
  };
</script>

{#snippet list(each: ListCase)}
  {const name = $derived(each.id.endsWith('unnamed') ? undefined : 'choice')}
  {#if each.component === 'select'}
    <Select
      id={each.id}
      {...name === undefined ? {} : { name }}
      presentation="listbox"
      label="Choice"
      options={optionsOf(each.count)}
      bind:value={
        () => values[each.id] ?? '',
        (next) => {
          values[each.id] = next;
          report('value', next);
        }
      }
      placeholder={each.placeholder ?? ''}
      readonly={each.readonly ?? false}
      disabled={each.disabled ?? false}
      {...each.outside ? { form: `${each.id}-form` } : {}}
      onValueChange={(next) => report('change', next)}
      onValueChangeRequest={(next) => answered(each.answer, next)}
      {...each.footer ? { footer } : {}}
    />
  {:else}
    <Combobox
      id={each.id}
      {...name === undefined ? {} : { name }}
      presentation="picker"
      label="Choice"
      options={optionsOf(each.count)}
      bind:value={
        () => values[each.id] ?? '',
        (next) => {
          values[each.id] = next;
          report('value', next);
        }
      }
      placeholder={each.placeholder ?? ''}
      maxVisibleOptions={each.maxVisibleOptions ?? 200}
      selectedIndicator={each.selectedIndicator ?? 'end'}
      disabled={each.disabled ?? false}
      loading={each.loading ?? false}
      onValueChange={(next) => report('change', next)}
      {...each.footer ? { footer } : {}}
    />
  {/if}
{/snippet}

{#snippet footer()}<a href="#all">See every option</a>{/snippet}

<div
  style={twins
    ? 'line-height: 2; text-align: center; text-transform: uppercase; white-space: nowrap; word-spacing: 0.25rem; letter-spacing: 0.02em'
    : undefined}
>
  {#each cases as each (each.id)}
    <div style="inline-size: 18rem; max-inline-size: 100%; margin-block-end: 1rem">
      {#if each.outside}{@render list(each)}{/if}
      <form
        id="{each.id}-form"
        method="post"
        action="/received"
        onsubmit={() => report('submit', each.id)}
      >
        <input type="hidden" name="before" value="1" />
        {#if !each.outside}{@render list(each)}{/if}
        <button name="after" value="1">Send {each.id}</button>
      </form>
    </div>
  {/each}
</div>
