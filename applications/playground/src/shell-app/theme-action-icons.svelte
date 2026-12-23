<script module lang="ts">
  /*
   * The icons on the builder's buttons, one per action, as snippets for a Button's `leadingIcon`:
   * the same action has the same icon in every editor.
   */
  import Check from '@lucide/svelte/icons/check';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import X from '@lucide/svelte/icons/x';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import SquarePen from '@lucide/svelte/icons/square-pen';
  import WandSparkles from '@lucide/svelte/icons/wand-sparkles';
  import Plus from '@lucide/svelte/icons/plus';
  import Link2 from '@lucide/svelte/icons/link-2';
  import Unlink2 from '@lucide/svelte/icons/unlink-2';
  import Palette from '@lucide/svelte/icons/palette';
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import Download from '@lucide/svelte/icons/download';

  export {
    addIcon,
    applyIcon,
    discardIcon,
    downloadIcon,
    fixIcon,
    linkIcon,
    paletteIcon,
    resetIcon,
    reviewIcon,
    showIcon,
    undoIcon,
    unlinkIcon,
  };
</script>

{#snippet applyIcon()}
  <Check size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet resetIcon()}
  <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet discardIcon()}
  <X size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet undoIcon()}
  <Undo2 size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet showIcon()}
  <SquarePen size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet fixIcon()}
  <WandSparkles size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet addIcon()}
  <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet linkIcon()}
  <Link2 size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet unlinkIcon()}
  <Unlink2 size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet paletteIcon()}
  <Palette size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet reviewIcon()}
  <ListChecks size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#snippet downloadIcon()}
  <Download size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}
