# @lostgradient/tree

The Cinder `tree` family: `_tree-expand-all`, `_tree-select-all`, `tree`, `tree-item`. `@lostgradient/cinder` depends on this private workspace and re-exports its components; a release of Cinder vendors these sources into its own `src`, so the published paths are unchanged. `packages/component-tooling/scripts/extract-families.ts` wrote it from `packages/component-tooling/families.json`.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
bun run test:slow
```
