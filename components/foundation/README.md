# @lostgradient/foundation

What more than one Cinder family needs: the shared internal and utility modules, the foundation stylesheets and layer order, the shared CSS partials, the icons, `date-value`, the command-list and sliding-dialog state, `_visually-hidden-live-region`, and the public hooks. This private workspace owns what `@lostgradient/cinder` used to hold under `src/_internal`, `src/utilities`, `src/styles` and `src/components/_internal`.

## Layout

- `src/_internal/` holds the shared internal modules (contexts, overlay and anchoring, text direction, transitions) and their policy documents.
- `src/utilities/` holds the shared utilities and the public hooks (`useAnnouncer`, `useHistory`, `useIntersection`, `useMutationObserver`, `useReducedMotion`, `useResizeObserver`, `useToast`, `useModal`, `useGuidance`).
- `src/styles/` holds `foundation.css`, `utilities.css`, `json-highlight.css` and the shared partials under `components/`.
- `src/components/` holds the icons, the command-list and sliding-dialog state, and the visually hidden live region.

Foundation imports no component and no family: `bun ../../packages/component-tooling/scripts/check-foundation-imports.ts` (run by `lint`) fails when a foundation module imports a directory `packages/component-tooling/families.json` lists as a family, or reaches outside the workspace. Tests that mount a component or a core fixture stay in Cinder, and a test that scans every Cinder stylesheet reads Cinder's files by path through `src/styles/cinder-source.test-support.ts`.

Cinder depends on this workspace. Its `all.css`, `index.css` and `components.css` import the stylesheets through `@lostgradient/foundation/foundation.css`, `@lostgradient/foundation/utilities.css` and `@lostgradient/foundation/components/_row-item.css`, and its modules import a shared module by subpath, such as `@lostgradient/foundation/utilities/class-names.ts`. Cinder re-exports the public hooks from its own root. A release of Cinder vendors these sources into its own `src`, so the published paths are unchanged.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
bun run test:slow
```
