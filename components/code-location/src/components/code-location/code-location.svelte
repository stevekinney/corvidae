<script lang="ts" module>
  export type { CodeLocationProps } from './code-location.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { CodeLocationProps } from './code-location.types.ts';
  import './code-location.css';

  let {
    file,
    line,
    lineEnd,
    column,
    class: customClassName,
    children,
    ...rest
  }: CodeLocationProps = $props();
  const hasRange = $derived(line !== undefined && lineEnd !== undefined && lineEnd > line);
</script>

<span class={classNames('cinder-code-location', customClassName)} {...rest}
  ><code
    ><span class="cinder-code-location__file">{file}</span>{#if line !== undefined}<span
        class="cinder-code-location__separator">:</span
      ><span class="cinder-code-location__number"
        >{line}{#if hasRange}–{lineEnd}{/if}</span
      >{#if !hasRange && column !== undefined}<span class="cinder-code-location__separator">:</span
        ><span class="cinder-code-location__number">{column}</span>{/if}{/if}</code
  >{#if children}{@render children()}{/if}</span
>
