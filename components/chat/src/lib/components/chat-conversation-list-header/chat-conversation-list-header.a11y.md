# ChatConversationListHeader accessibility

## Pattern

ChatConversationListHeader packages a list pane's heading, search field and status segments. The title is a heading of the level the host chooses, the search field is a labelled search box, and the segments are a labelled radio group, so each has an accessible name without relying on position or colour.

Purpose: Header of the conversation list beside an open Chat: the title with the host's action, a search field and status segments with counts.

## Use when

- Heading a list of conversations drawn beside an open Chat, with a New action, a search field and status segments.
- Composing the list pane of a list-detail layout with chat-conversation-list in its stacked presentation.

## Avoid when

- Heading the active conversation itself — use chat-conversation-header.
- Rendering the rows of the list — use chat-conversation-list.

## Keyboard and focus

The search field and the segments are native Cinder controls with their own keyboard behavior: Tab reaches the field, then the segments as one radio group, which Arrow keys move through. The host's action keeps its own focus order, after the title.

Keep focus indicators visible. If you wrap or restyle ChatConversationListHeader, verify the focused element remains visually apparent in default and forced-colors modes.

## Names, roles, and state

Pass `searchLabel` and `segmentsLabel` in the page's language: the search box and the segment group take them as their accessible names. A segment's count is part of its name, and a count the host is still reading (`pending`) is drawn as a placeholder, not a zero.

The layout uses logical properties, so the header mirrors on a right-to-left page, and it adds no motion of its own.
