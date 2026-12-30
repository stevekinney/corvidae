<script lang="ts">
  /**
   * The name a remote agent gave itself, in the words around it: "for remote agent “Nightly planner”".
   * The name is the caller's own, so it is isolated from the direction of the words beside it, and
   * takes the ellipsis when the line is too short for it. A screen reader reads the whole name. With
   * `reachable`, a name that is cut also takes focus and opens a tooltip with the whole of it; a row
   * that is one button leaves that out.
   */
  import { Text } from '@lostgradient/cinder';

  interface RemoteAgentNameProps {
    readonly name: string;
    /** The words before the name and after it. */
    readonly around: readonly [before: string, after: string];
    readonly reachable?: boolean;
  }

  let { name, around, reachable = false }: RemoteAgentNameProps = $props();
</script>

<span class="ib-remote-agent-name"
  ><span class="ib-remote-agent-name__words">{around[0]}</span>{#if reachable}<Text
      as="bdi"
      truncate="end"
      text={name}
    />{:else}<bdi>{name}</bdi>{/if}<span>{around[1]}</span></span
>

<style>
  .ib-remote-agent-name {
    display: inline-flex;
    max-inline-size: 100%;
    white-space: nowrap;
    vertical-align: bottom;
  }

  .ib-remote-agent-name__words {
    flex: none;
  }

  bdi {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
