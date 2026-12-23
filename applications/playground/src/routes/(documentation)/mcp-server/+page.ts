import type { PageMetadata } from '@lostgradient/velveteen/universal';

import { documentationArticle } from '../../../documentation-article.ts';

export const metadata = {
  title: 'MCP server',
  description:
    'Connect Claude Code, Codex, Cursor or VS Code to the Cinder MCP server, so your coding agent can look up components, guidance and design tokens.',
  structuredData: documentationArticle('Cinder', 'MCP server'),
} satisfies PageMetadata;
