# @lostgradient/examples

Every Cinder component's playground examples, and the tests and fixtures that mount components of more than one family. This private workspace depends on `@lostgradient/cinder` and its families; nothing depends on it, so an example may mount any component without making its family depend on another.

## Layout

- `src/components/<component>/examples/` holds the component's `*.example.svelte` files. Their titles and order stay in `<component>.examples.json` beside the component, in the workspace that owns it.
- `src/components/` also holds the fixtures, harnesses and tests that mount components outside one family, at the paths they had in Cinder.

The playground, the design-system build, the browser-fixture manifest and Cinder's metadata read examples from here through `cinderExampleRoots` in `packages/component-tooling/scripts/lib/component-families.ts`. A release of Cinder never shipped example source: its published `@lostgradient/cinder/<component>/examples` subpath is the metadata core generates from each component's `<component>.examples.json`. `packages/component-tooling/scripts/extract-families.ts examples` writes this workspace.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
bun run test:slow
```
