<script lang="ts" module>
  export type {
    RoutingDiagramProps,
    RoutingDiagramPath,
    RoutingDiagramNode,
  } from './routing-diagram.types.ts';
</script>

<script lang="ts">
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { RoutingDiagramNode, RoutingDiagramProps } from './routing-diagram.types.ts';
  import './routing-diagram.css';

  let {
    paths,
    emptyText = 'Direct',
    onNodeSelect,
    class: className,
  }: RoutingDiagramProps = $props();
  const name = (node: RoutingDiagramNode) =>
    node.marker ? `${node.name}, ${node.marker}` : node.name;
</script>

<div class={classNames('cinder-routing-diagram', className)}>
  {#each paths as path (path.id)}
    <div role="group" aria-label={path.label} class="cinder-routing-diagram__path">
      <span class="cinder-routing-diagram__end" aria-hidden="true">{path.input}</span>
      <div class="cinder-routing-diagram__nodes" data-parallel={path.parallel || undefined}>
        {#each path.nodes as node (node.id)}
          {#if onNodeSelect}
            <Button
              class="cinder-routing-diagram__stage"
              variant="secondary"
              size="sm"
              aria-label={name(node)}
              onclick={() => onNodeSelect?.(node.id, path.id)}
            >
              {#if node.marker}<span class="cinder-routing-diagram__marker">{node.marker}</span
                >{/if}
              {node.name}
            </Button>
          {:else}
            <span aria-hidden="true">{name(node)}</span>
          {/if}
        {:else}
          <span aria-hidden="true">{emptyText}</span>
        {/each}
      </div>
      <span class="cinder-routing-diagram__end" aria-hidden="true">{path.output}</span>
      <ol
        class="cinder-routing-diagram__sequence"
        aria-label={path.label + (path.parallel ? ' parallel path' : ' path')}
      >
        <li>{path.input}</li>
        {#each path.nodes as node (node.id)}
          <li>{name(node)}</li>
        {:else}
          <li>{emptyText}</li>
        {/each}
        <li>{path.output}</li>
      </ol>
    </div>
  {/each}
</div>
