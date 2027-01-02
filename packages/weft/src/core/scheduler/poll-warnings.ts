/**
 * What a scheduler says of its polls, once per change: a store that stays away would otherwise be
 * told of at every poll.
 */
export type PollWarnings = {
  /**
   * Waits for `poll` and never rejects, because an unhandled rejection would end the process. Says
   * nothing once `stopped`: the host may close the storage then.
   */
  readonly watch: (poll: Promise<void>, stopped: () => boolean) => Promise<void>;
  /** The entry at `key` cannot be decoded, and was stepped over. */
  readonly undecodable: (key: string, cause: unknown) => void;
};

/** Tells `warn` when polls begin to fail, when they succeed again, and of each undecodable entry. */
export function createPollWarnings(
  warn: (warning: Error) => void = (warning) =>
    console.error('[weft] Timer poll warning:', warning),
): PollWarnings {
  let failing = false;
  const undecodable = new Set<string>();
  const change = (fails: boolean, warning: Error): void => {
    if (fails === failing) return;
    failing = fails;
    warn(warning);
  };
  return {
    watch: async (poll, stopped) => {
      try {
        await poll;
        if (!stopped()) change(false, new Error('The timer poll can read its storage again.'));
      } catch (cause) {
        if (stopped()) return;
        change(
          true,
          cause instanceof Error ? cause : new Error('The timer poll failed.', { cause }),
        );
      }
    },
    undecodable: (key, cause) => {
      if (undecodable.has(key)) return;
      undecodable.add(key);
      warn(new Error(`The timer entry at "${key}" cannot be decoded, and is skipped.`, { cause }));
    },
  };
}
