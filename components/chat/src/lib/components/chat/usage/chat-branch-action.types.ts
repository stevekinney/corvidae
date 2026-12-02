/** Props for the ChatBranchAction component. */
export type ChatBranchActionProps = {
  /** The message the branch continues from, or `null` for a branch from before the first message. Handed back to `onBranch`. */
  messageId: string | null;
  /** The visible label. Default `Branch`. */
  label?: string;
  /** The accessible name, which says where the branch starts (after this reply, or before this message). Default the label. */
  ariaLabel?: string;
  /** Whether a branch is being made. Disables the action. Default `false`. */
  disabled?: boolean;
  /** Called when the person asks for a branch. */
  onBranch: (messageId: string | null) => void;
};
