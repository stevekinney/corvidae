<script lang="ts" module>
  /** Props for the ChatBranchAction component. */
  export type ChatBranchActionProps = {
    /** The message the branch continues from. Handed back to `onBranch`. */
    messageId: string;
    /** The visible label. Default `Branch`. */
    label?: string;
    /** The accessible name, which says where the branch starts (after this reply, or before this message). Default the label. */
    ariaLabel?: string;
    /** Whether a branch is being made. Disables the action. Default `false`. */
    disabled?: boolean;
    /** Called when the person asks for a branch. */
    onBranch: (messageId: string) => void;
  };
</script>

<script lang="ts">
  /**
   * The optional Branch action on a message: a ghost button with the branch icon, for a host that
   * can continue a conversation from a message (pass it in `messageActions`). A host that cannot
   * leaves it out, so Chat itself draws no Branch.
   */
  import { Button, GitBranch } from '@lostgradient/cinder';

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
