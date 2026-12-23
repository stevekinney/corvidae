<script lang="ts">
  /**
   * The optional Branch action on a message: a ghost button with the branch icon, for a host that
   * can continue a conversation from a message (pass it in `messageActions`). A host that cannot
   * leaves it out, so Chat itself draws no Branch.
   */
  import { Button, GitBranch, Tooltip } from '@lostgradient/cinder';
  import { watchGlyph } from '../message/fit-line-labels.ts';
  import type { ChatBranchActionProps } from './chat-branch-action.types.ts';
  import './chat-usage.css';

  let {
    messageId,
    label = 'Branch',
    ariaLabel = label,
    disabled = false,
    onBranch,
    ...rest
  }: ChatBranchActionProps & Record<string, unknown> = $props();

  /** Whether the line has given up the word, which is when the tooltip is offered. */
  let glyph = $state(false);
</script>

<!-- A line that would wrap draws the glyph alone (`fitLineLabels` hides the word), and only then
     does the tooltip say what the glyph does; the accessible name is the button's own. -->
<Tooltip text={glyph ? ariaLabel : ''} placement="bottom" describe={false}>
  <Button
    type="button"
    {...rest}
    {@attach watchGlyph('all', (value) => (glyph = value))}
    class="chat-message-action-button cinder-chat-branch-action"
    size="xs"
    variant="ghost"
    aria-label={ariaLabel}
    {disabled}
    onclick={() => onBranch(messageId)}
  >
    <GitBranch class="cinder-icon-xs" />
    <span class="cinder-chat-branch-action__label">{label}</span>
  </Button>
</Tooltip>
