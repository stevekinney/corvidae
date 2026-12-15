# @lostgradient/tokens

The Cinder design-token corpus, its resolver and runtime, the token stylesheets, and the token tooling. This private workspace owns what `@lostgradient/cinder` used to hold under `src/tokens`, plus the stylesheets it generates from them.

## Layout

- `src/tokens/` holds the DTCG corpus (`sets/`, `themes/`, `modes/`), the resolver, the generated `resolved/*.json`, and the runtime (`runtime/`) that evaluates, authors and measures themes.
- `src/styles/tokens.css`, `tokens-base.css` and `token-utilities.css` are the stylesheets the corpus generates.
- `scripts/tokens/` holds the generators and validators.

Cinder depends on this workspace and keeps exporting `@lostgradient/cinder/tokens/runtime`. Its `all.css` and `index.css` import the token stylesheets through `@lostgradient/tokens/tokens.css`. A release of Cinder vendors these sources into its own `src`, so the published paths are unchanged.

## Commands

```bash
bun run tokens:generate   # regenerate the checked-in documentation tables and the generated files
bun run tokens:check      # fail when the generated files drift from the corpus
bun run metadata          # seed the git-ignored generated files a fresh checkout lacks
bun run lint
bun run typecheck
bun run test
```

The generated files are git-ignored. `ensureCinderGenerated()` in `components/core/scripts/ensure-cinder-generated.ts` regenerates them when they are missing or older than their inputs.
