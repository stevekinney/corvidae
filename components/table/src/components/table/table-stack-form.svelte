<script lang="ts" module>
  /** Which form a table may take: `card`, `control`, or `none`, as `table-stack-rules.ts` words it. */
  export type StackForm = 'card' | 'control' | 'none';

  /**
   * `fit` tables stack as cards unless a cell holds a control that fills it, which asks for the
   * control layout; other tables take the control layout when any cell holds a control.
   */
  export function stackFormOf(fit: boolean, hasControls: boolean, fills: boolean): StackForm {
    if (fit) return fills ? 'control' : 'card';
    return hasControls ? 'control' : 'none';
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  /**
   * Tells Table, on the server, whether its cells hold controls. The cells render after the
   * `<table>` tag whose form they decide, so Table renders this after them with `bind:`. Svelte
   * renders a template with a component binding again when the binding changes, and the second pass
   * writes the right form on the tag. It binds only when there is a control to report, so a table
   * without one renders once. In the browser cells report as they mount, and this does nothing.
   */
  let {
    controls = $bindable(),
    read,
  }: {
    controls: 'fit' | 'fill' | undefined;
    read: () => 'fit' | 'fill' | undefined;
  } = $props();

  if (typeof window === 'undefined') controls = untrack(() => read());
</script>
