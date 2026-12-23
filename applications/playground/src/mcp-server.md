# MCP server

Left alone, a coding agent guesses at a component library: an import path that doesn’t exist, a prop from some other project, a hand-written dialog when Cinder already has one. The Cinder MCP server lets the agent look it up. It’s a remote server that speaks the [Model Context Protocol](https://modelcontextprotocol.io). It covers Cinder along with its Chat, Editor and Terminal packages, and every tool on it is read-only.

There’s nothing to install and no account or API key. You only need the address:

```text
https://cinder.website/mcp
```

## Connect Your Agent

### Claude Code

Run this from your project to add the server to [Claude Code](https://code.claude.com/docs/en/mcp):

```bash
claude mcp add --transport http \
  --scope project cinder \
  https://cinder.website/mcp
```

The `project` scope writes the server to `.mcp.json` at the root of the project, so you can commit it and everyone on the team gets it. Claude Code asks each person to approve the server before it connects. Use `--scope user` instead to have it in all of your own projects.

### Codex

This adds the server to your [Codex](https://learn.chatgpt.com/docs/extend/mcp) configuration, for every project:

```bash
codex mcp add cinder --url https://cinder.website/mcp
```

### Cursor

Add the server to `.cursor/mcp.json` in your project, or to `~/.cursor/mcp.json` for every project. [Cursor’s documentation](https://cursor.com/docs/mcp) covers both files.

```json
{
  "mcpServers": {
    "cinder": {
      "url": "https://cinder.website/mcp"
    }
  }
}
```

### VS Code

Copilot in [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) reads `.mcp.json` at the root of the workspace. It’s the file Claude Code uses, so one copy serves both:

```json
{
  "mcpServers": {
    "cinder": {
      "type": "http",
      "url": "https://cinder.website/mcp"
    }
  }
}
```

### Other Clients

Any client that supports remote servers over Streamable HTTP can connect. Give it the address above and leave authentication empty.

## Check the Connection

Start a new session and ask for something only the server would know:

```text
Use the Cinder MCP server to find a
component for picking a date range.
Show me its import and its props.
```

The agent should call `search_components`, then `get_component`. If it answers without calling either, the server probably isn’t connected: run `/mcp` in Claude Code or `codex mcp list` in a terminal to see what’s connected.

## Tools

Your agent picks the tool, so you never have to name one. Here’s what it has to work with:

| Tool | What it answers |
| --- | --- |
| `search_components` | Which component does this job? |
| `get_component` | How do I use it? Returns its import, props, CSS variables, examples, constraints and accessibility notes. |
| `compare_components` | Two components look right. Which one fits? |
| `get_guidance` | How does Cinder compose a page, a form or an overlay, and how should the copy read? |
| `find_tokens` | Which design token do I use here, and what are its light and dark values? |
| `get_rule_guidance` | Does Cinder already handle this [Loupe](https://github.com/stevekinney/loupe) interface rule, such as `UI-279`? |
| `list_decisions` | What has already been decided about Cinder’s design? |

## Get Your Agent to Use It

The server tells an agent to look a component up before building one. Saying so in your own repository makes it stick. Add this to `CLAUDE.md` or `AGENTS.md`:

```text
This project uses Cinder for its
interface. Before you build or change
an interface element, look it up with
the Cinder MCP server and use the
import path it returns. If no
component fits, say so before you
write one by hand.
```

Then ask for the interface you want in plain words:

- “Build a settings page with a form for the profile and a separate section for deleting the account.”
- “Should this be a Modal or a Drawer?”
- “Replace the hard-coded colors in this file with Cinder tokens.”

## Versions

Answers describe the `main` branch of Cinder, which can be ahead of the version you installed. Each result includes a `publishedVersion`: the latest release on npm when this site was built, or `null` when there isn’t one. If your agent uses a prop that your copy doesn’t have, compare that version with the one you have installed.
