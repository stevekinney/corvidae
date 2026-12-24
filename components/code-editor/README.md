# @lostgradient/code-editor

The Cinder `code-editor` family: `code-editor`. It owns the CodeMirror runtime and language dependencies, and `@lostgradient/json-editor` is built on it. `@lostgradient/cinder` depends on this private workspace and re-exports its components; a release of Cinder vendors these sources into its own `src`, so the published paths are unchanged.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
```
