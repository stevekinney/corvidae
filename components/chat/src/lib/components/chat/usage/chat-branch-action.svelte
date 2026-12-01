<script lang="ts">
  /**
   * The optional Branch action on a message: a ghost button with the branch icon, for a host that
   * can continue a conversation from a message (pass it in `messageActions`). A host that cannot
   * leaves it out, so Chat itself draws no Branch.
   */
  import { Button, GitBranch } from '@lostgradient/cinder';
  import type { ChatBranchActionProps } from './chat-branch-action.types.ts';

  let {
    messageId,
    label = 'Branch',
    ariaLabel = label,
    disabled = false,
    onBranch,
    ...rest
  }: ChatBranchActionProps & Record<string, unknown> = $props();
</script>

<Button
  type="button"
  {...rest}
  class="chat-message-action-button cinder-chat-branch-action"
  size="xs"
  variant="ghost"
  aria-label={ariaLabel}
  {disabled}
  onclick={() => onBranch(messageId)}
>
  <GitBranch class="cinder-icon-xs" />
  {label}
</Button>
