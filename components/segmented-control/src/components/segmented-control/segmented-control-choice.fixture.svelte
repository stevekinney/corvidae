<!-- A named choice whose page may refuse it, and whose first option takes attributes of its own. -->
<script lang="ts">
  import Segment from '../segment/segment.svelte';
  import { SegmentedControl } from './index.ts';

  type Props = {
    value: string;
    accepts?: boolean;
    onValueChange?: (value: string) => void;
    option?: Record<string, unknown>;
  };

  let { value, accepts = true, onValueChange, option = {} }: Props = $props();

  // svelte-ignore state_referenced_locally
  let kept = $state(value);
</script>

<SegmentedControl
  id="choice"
  name="choice"
  label="Choice"
  bind:value={
    () => kept,
    (next) => {
      if (accepts && next !== undefined) kept = next;
    }
  }
  onValueChange={(next) => onValueChange?.(next)}
>
  <Segment value="list" {...option}>list</Segment>
  <Segment value="board">board</Segment>
</SegmentedControl>
