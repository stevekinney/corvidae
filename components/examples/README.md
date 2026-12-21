# @lostgradient/examples

Every Cinder component's playground examples, and the tests and fixtures that mount components of more than one family. This private workspace depends on `@lostgradient/cinder` and its families; nothing depends on it, so an example may mount any component without making its family depend on another.

## Layout

- `src/components/<component>/examples/` holds executable scenarios and their module metadata. An exceptional order is authored as `exampleOrder` in the component metadata.
- `src/components/` also holds the fixtures, harnesses and tests that mount components outside one family, at the paths they had in Cinder.

The playground, the design-system build, the browser-fixture manifest and Cinder's metadata read examples from here through `cinderExampleRoots` in `packages/component-tooling/scripts/lib/component-families.ts`. Cinder generates its published `@lostgradient/cinder/<component>/examples` metadata from the executable scenarios. `packages/component-tooling/scripts/extract-families.ts examples` writes this workspace.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
bun run test:slow
```
