# @lostgradient/component-tooling

The generators, checks, scaffolding, schemas and component-free test helpers that component packages share (COR-2079). Cinder's package scripts run them by path (`bun ../../packages/component-tooling/scripts/<script>.ts`) from the package's own directory, so a check reads the package it runs in.

## What it holds

- `scripts/`: the component artifact generators (`generate-*.ts`), the checks (`check-*.ts`), `create-component.ts` and `create-package.ts`, the shared test preload (`preload.ts`), and the family map (`derive-families.ts`, with `family-rules.json` and the generated `families.json`).
- `src/schemas/`, `src/manifest.meta.ts` and `src/schema-types.ts`: the schemas and types the generators write against. Cinder re-exports the schema types its generated modules import.
- `src/test/`: test helpers that import no component, exported as `@lostgradient/component-tooling/test/<file>`.

## Commands

```sh
bun run create-package <name>   # scaffold components/<name> as a family package
bun run families:generate       # rewrite families.json from family-rules.json and the import graph
bun run families:check          # exit 1 when families.json is stale
bun run tokens:audit            # the token-usage report over every component workspace
```

## Loupe rule claims

A component's `<name>.meta.json` may carry `rules`, each entry `{ id, handling, option?, note, test?, conditions?, decision? }` naming a Loupe rule (`UI-NNN`) and how Cinder answers it: `default` (with no input), `option` (through the prop or part named in `option`), `caller` (the page must) or `departs` (Cinder departs from the rule on purpose). `default` and `option` also name a `test`, a repository path to a test that shows the claim, which must exist, and that test must exercise the claim's own `conditions`. `departs` names the `decision` that settled it, an id in `components/ui.decisions.json` or a COR issue, and never a `test`. `conditions` says when a claim holds, as `key: value` strings in the vocabulary of that ledger (`pointer: coarse`, `hover: none`, `theme: dark`, `width: ...`, `sheet: docked`), each a string with a key and no prose; a key outside it, or a string with no `key: ` prefix, fails the check. A claim no component owns goes in `rules.meta.json` at a workspace root, with a `subject` (the export or token) on each entry; core's manifest lists those of itself and of the workspaces it vendors (foundation and tokens) in its top-level `rules`, apart from its components.

A component's `<name>.meta.json` may also carry `settableVariables`, each entry `{ name, description }`: a CSS variable a page is meant to set on the component, and what setting it does. The generated `variables` artifact lists only what a stylesheet declares, so a variable the stylesheet reads with a fallback and leaves to the page (`--cinder-data-list-inline-inset`) is listed here, and the manifest and the MCP's `get_component` publish it beside `variables`. The reader fails a name no `var()` in the component's own `.css` files reads. List a variable only when a page is meant to set it, never internal or script-set state (a hue, an index, a progress, a column count). The field is named `settableVariables` because `variables` already means what a stylesheet declares, and `rules` and `a11y` set the precedent of one plain noun per authored fact. The schema is `lib/settable-variables.ts`'s, and the manifest schema copies in chat and editor repeat it.

A component's `<name>.meta.json` may also carry `settableVariables`, each entry `{ name, description }`: a CSS variable a page is meant to set on the component, and what setting it does. The generated `variables` artifact lists only what a stylesheet declares, so a variable the stylesheet reads with a fallback and leaves to the page (`--cinder-data-list-inline-inset`) is listed here, and the manifest and the MCP's `get_component` publish it beside `variables`. The reader fails a name no `var()` in the component's own `.css` files reads. List a variable only when a page is meant to set it, never internal or script-set state (a hue, an index, a progress, a column count). The field is named `settableVariables` because `variables` already means what a stylesheet declares, and `rules` and `a11y` set the precedent of one plain noun per authored fact. The schema is `lib/settable-variables.ts`'s, and the manifest schema copies in chat and editor repeat it.

The metadata check refuses a rule ID that Loupe does not have, using `src/loupe-rules.index.json`: the index of one Loupe release (its `loupeVersion`), pinned here because Loupe is not a dependency. Rebuild it from a Loupe checkout or an installed plugin, a directory holding `skills/ui-rules/rules.index.json`:

```sh
bun packages/component-tooling/scripts/build-loupe-rules-index.ts <path to Loupe> [--output <file>]
```

The schemas (`component-meta.schema.json` and `rules-meta.schema.json`) are generated from `scripts/lib/rule-claims.ts` by `bun packages/component-tooling/scripts/convert-component-metadata.ts`.

`test` runs the tooling's own tests and the token-usage audit in strict mode, so a change to any component workspace's source re-runs it. `family-rules.fixture.json` holds the reviewed rules (COR-2446); a test keeps `family-rules.json` equal to it. `scripts/move-cinder-tooling.ts` is the re-runnable script that moved this code out of Cinder.
