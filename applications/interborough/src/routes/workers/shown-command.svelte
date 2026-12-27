<script lang="ts">
  /**
   * A command inside a sentence. On a narrow page it breaks after a slash or a space and never
   * inside a folder's name, and it reads left to right whichever way the page does.
   */
  import { Text } from '@lostgradient/cinder';

  interface Props {
    readonly command: string;
  }

  let { command }: Props = $props();

  const parts = $derived(command.split(/(?<=[^.][/ ])/));
</script>

<Text variant="code" dir="ltr"
  >{#each parts as part, index (index)}<span class="ib-shown-command__part">{part}</span><wbr
    />{/each}</Text
>

<style>
  .ib-shown-command__part {
    white-space: nowrap;
  }
</style>
