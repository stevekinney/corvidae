export const AGENT_RESTORE_COPY = {
  title: 'Couldn’t restore.',
  unchanged: (current: number): string =>
    `Nothing changed; Version ${String(current)} is still current.`,
  stale:
    'This agent changed after the page loaded. Review the latest version in the confirmation before restoring again.',
};
