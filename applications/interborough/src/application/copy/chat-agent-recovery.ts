/** Text for plugin agents that cannot start a new chat until their plugin is enabled. */
export const CHAT_AGENT_RECOVERY_COPY = {
  unavailable: 'Unavailable',
  enablePlugin: (plugin: string): string => `Enable the ${plugin} plugin and restart`,
} as const;
