<script lang="ts" module>
  import type { MessageRole } from './message.types.ts';

  export type { MessageProps, MessageRole } from './message.types.ts';

  // Pure constant — hoisted to module scope so it is allocated once per module
  // evaluation rather than on every component instantiation.
  const defaultNames: Record<MessageRole, string> = {
    user: 'You',
    assistant: 'Assistant',
    system: 'System',
  };
</script>

<script lang="ts">
  import type { MessageProps } from './message.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './message.css';

  let {
    role,
    datetime,
    timestamp,
    name,
    nameVisible = true,
    class: className,
    children,
    ...rest
  }: MessageProps = $props();

  const visibleName = $derived(name ?? defaultNames[role]);
</script>

<article {...rest} data-cinder-role={role} class={classNames('cinder-message', className)}>
  <header class="cinder-message__header">
    <span class={classNames('cinder-message__name', !nameVisible && 'cinder-sr-only')}
      >{visibleName}</span
    >
    {#if datetime}
      <time class="cinder-message__time" {datetime}>{timestamp ?? datetime}</time>
    {/if}
  </header>
  <!-- children is required by MessageProps; optional-chain guards against dynamic
       JS consumers or future relaxation of the type contract. -->
  {#if children}
    <div class="cinder-message__body">
      {@render children()}
    </div>
  {/if}
</article>
