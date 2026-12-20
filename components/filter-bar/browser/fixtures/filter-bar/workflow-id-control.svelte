<script lang="ts">
  /**
   * The custom facet the FilterBar sections of `filter-bar.svelte` draw: a text field for a
   * workflow's ID. `testId` marks the control's box, so a spec can read where it sits.
   */
  import { default as Input } from '@lostgradient/input/components/input/index.ts';

  let {
    value,
    onValueChange,
    disabled,
    testId,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    disabled: boolean;
    testId: string;
  } = $props();

  const id = $props.id();
</script>

<div data-testid={testId} class="filter-bar-workflow-id">
  <Input {id} label="Workflow ID" labelVisible={false} {value} {onValueChange} {disabled} />
</div>

<style>
  /* A text field's width in a row of chips. */
  .filter-bar-workflow-id {
    inline-size: var(--filter-bar-fixture-field, 9rem);
  }
</style>
