/**
 * The application fixtures in `fixtures/`, by component, that chat's browser suite serves. The
 * shared fixture host serves them too, so its component sweep covers them.
 */
export const chatAppFixtureDeclarations = {
  chat: ['assertion'],
  'chat-mcp-app': ['assertion'],
  'chat-mcp-app-fill': ['assertion'],
  'chat-conversation-list': ['assertion'],
  'conversation-markdown': ['assertion'],
  // The composer's rich text editor: empty, holding formatted Markdown, disabled with a draft, and
  // with a file attached; the host reads the name from `?fixture=` (`chat-composer.svelte`).
  'chat-composer': ['assertion', 'formatted', 'disabled', 'attachment'],
  'a2ui-a2a-part': ['assertion'],
  'a2ui-surface': ['assertion'],
  'chat-composer-popover': ['assertion'],
  'chat-conversation-header': ['assertion'],
  'chat-navigation-rail': ['assertion'],
  'size-containers': ['assertion'],
  'chat-stress': ['assertion'],
  'conversation-transcript': ['assertion'],
  'chat-tool-rows': ['assertion'],
} as const satisfies Record<string, readonly string[]>;
