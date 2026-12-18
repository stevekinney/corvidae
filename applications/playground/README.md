# Cinder playground

The component playground and documentation site for Cinder, Chat, and Editor. Velveteen renders the landing page, component documentation, theme builder, and preview. The Bun host supplies component metadata, example and fixture sources, and live reload. The production build writes prerendered HTML, page data, and browser assets to `build/` for Vercel.

This is a private application. Nothing in it is published to npm, and it is excluded from the public mirrors, which the separate `corvidae-mirror` repository's tooling produces.

## Commands

Run every command from the repository root.

```bash
bun run --filter=@lostgradient/playground dev
bun run --filter=@lostgradient/playground build
bun run --filter=@lostgradient/playground test
bun run --filter=@lostgradient/playground test:browser
bun run --filter=@lostgradient/playground lint
bun run --filter=@lostgradient/playground typecheck
bun run --filter=@lostgradient/playground test:production
bun run --filter=@lostgradient/playground test:lifecycle
```

- `dev` starts the server with `bun --watch`. It prefers port 5555 (or `PORT`) and scans upward when that port is busy.
- `build` writes the static export to `build/` and needs no flags. The script supplies the two settings the exporter requires: `PLAYGROUND_BASE_URL=https://cinder.website`, because the exporter refuses to run without an HTTPS origin and `turbo run build` supplies no environment, and `NODE_ENV=production`, so a local build compiles the same production Svelte output that the Worker deploys rather than the development variant with its diagnostics. That origin is a deployment constant; change it in `package.json` if the site moves. The build also writes `build-report/export-report.json` beside `build/` (never inside it): the canonical routes, the source SHA (`WORKERS_CI_COMMIT_SHA`, else `git rev-parse HEAD`) and whether the tree was dirty, `NODE_ENV`, the export duration, the peak resident set in bytes, and the build digest.
- `test` runs `scripts/run-tests.ts`, which starts one fresh `bun test` process for each test file that drives a build, so one file's compiled state cannot corrupt another's.
- `test:browser` runs the Playwright specs in `tests/` against the dev server, which it starts on port 54231 (`PLAYGROUND_BROWSER_PORT`). The server prepares the Velveteen generation and component manifests before it reports ready; `PLAYGROUND_BROWSER_REUSE=1` reuses one that is already running. `PLAYGROUND_BROWSER_STATIC=1` adds a project that exports the site and runs every theme builder spec against the exported files. It is an explicit command, not part of the turbo `test` or root `validate` graph.
- `lint` runs oxlint, then `scripts/check-raw-native-controls.ts` and `scripts/generate-compound-families.ts --check`.
- `test:slow` runs the slow test files (`bun scripts/run-tests.ts --slow`). `clean` removes the generated output (`scripts/clean.ts`).
- `test:production` is the static production gate (`scripts/check-static-playground.ts`). It verifies an existing `build/` exactly as the static host serves it, needs no credentials, and never starts the development server or compiler. It is not part of `test` or the root `validate` graph, because it launches Chromium. Options: `--directory <dir>` (default `build/`), `--export-report <file>` (default `build-report/export-report.json`), `--output <dir>` (default `production-gate-results/`, which the development Playwright run never cleans, or a `shard-<i>-of-<n>/` directory beneath it for a shard), `--shard <index>/<count>` (default `1/1`), `--workers <n>` (default 4), and `--allow-source-mismatch` (fixtures and smoke runs only). Pass options after `--`, as in `bun run --filter=@lostgradient/playground test:production -- --shard 1/8`.
- `test:lifecycle` proves the gate's runner leaves no process behind on any exit path: the stand-in cases (also part of `test:slow`) and one case that interrupts a real Chromium run.

## What lives here

- `src/` holds the server, the documentation page, the shell app, and the shell. Examples live in `<component>/examples/` folders: Cinder's in the `@lostgradient/examples` workspace (`components/examples/src/components`), which may mount any Cinder component, and the Chat and Editor examples beside the components they document.
- `scripts/` holds the static exporter, the test runner, and the example audits.
- `src/landing.md` is a copy of the public Cinder repository's README, which the home page renders. It is owner-maintained content and can drift from the README in `stevekinney/cinder`; refresh it from there when the public README changes.

## Decisions to know about

- Displayed package versions are the `workspace` sentinel, because Corvidae packages carry no version and the `components.json` files carry an absent or stale one.
- The Velveteen browser build lazily imports each example and the selected component implementation. Documentation HTML and its initial page data ship together. Client navigation on the static site reads the destination from `/_page-data/`.
- Filesystem roots resolve from the package name with `import.meta.resolve`, never from a spelled-out layout. The GitHub links the pages build point at the public mirror's layout (`packages/components`, `packages/chat`, `packages/editor` in `stevekinney/cinder`) on purpose, so those strings do not follow the move.
- The playground keeps its own copies of the example-harness strip, the source fingerprint, the fixture loader wrapper, and the token introspection helpers rather than reaching into another workspace.
- Process environment is read only through `src/environment-configuration.ts` and, for the browser test settings, `scripts/environment-configuration.ts`.

## The static production gate

The gate runs in two layers. First the runner starts the static server (`scripts/static-playground-server.ts`, which applies `static-host.json`'s `cleanUrls`, `rewrites`, `redirects`, and `headers` by reading that file) and runs every check that needs no browser (`scripts/static-playground-preflight.ts`): the export report exists, its build digest matches the served bytes, its route count matches `sitemap.xml` and the route HTML files, `NODE_ENV` was `production`, and its source SHA is the clean `HEAD`; every canonical route answers 200 with prerendered content, a distinct title and description, canonical metadata, exactly one `h1`, and an initial Velveteen payload with a matching static navigation response; required assets resolve and the initial payload budgets hold; `/c/<name>` answers the configured 301, configured headers are present, and an unknown path is a 404; and no served file contains a credential-shaped environment value or is a test file or fixture. Any failure ends the run before Chromium starts. Then Playwright runs `tests/playground-production.playwright.ts` over one case per route and viewport: every component route (its Playground followed by its documentation) and every other route, each at 1440px and 390px. A case fails on a page error, a console error or warning, a failed same-origin request, any axe violation for WCAG 2.0 and 2.1 A and AA, horizontal overflow at 390px, or a Playground without a positive mounted signal. Timeouts are Playwright's defaults and retries are zero.

The build digest is the SHA-256 of the served directory's manifest: one `<sha256>  <path>` line per file, keyed by its POSIX path relative to that directory and sorted by path. `production-gate-results/` holds `report.json` (each failing case with its diagnostics and screenshot path, the case count, worker count, source SHA, build digest, export duration, and peak resident set; after a static-server death, also `failurePhase`, the cases that completed, and the `inFlightCases`), the manifest as `manifest.sha256`, and failure screenshots. Run the gate after a direct `bun run --filter=@lostgradient/playground build`, not a `turbo run build` restored from cache: a cached `build/` without its matching report fails the digest or source check, on purpose. When the static server dies, the diagnosis names the phase: `startup` (before it reported a port), `first-request` (during the HTTP preflight, whose outstanding requests are aborted so the gate exits promptly), `hydration` (a browser case had started and none had completed), or `mid-run` (at least one case had completed), followed by the cases in flight.

This is a manual practice: no workflow runs the gate or the browser suite, while `main.yml` runs this workspace's `lint`, `typecheck`, `test` and `test:slow`. Before merging a change that can affect the playground, run `bun run --filter=@lostgradient/playground build` and then `test:production` on the pull request's head, and record the case count, the build digest, and the exit status in the pull request body. Comparing the deployed site's digest with that report is likewise a manual verification step after the deployment.

## Deployment

cinder.website is served by the `cinder` Cloudflare Worker, configured by `wrangler.jsonc`. The Worker applies the response headers and the `/c/:name` redirect from `static-host.json` (through `scripts/static-host-policy.ts`) and returns the exported files from its static asset binding.

Workers Builds deploys it from this repository on every push to `main` that touches a watched path. The build runs at the repository root with `BUN_VERSION` set to the root `packageManager` version. Its commands are:

```sh
NODE_ENV=development bun install --frozen-lockfile && bunx turbo run build --filter=@lostgradient/playground
bunx wrangler@4.171.1 deploy --config applications/playground/wrangler.jsonc
```

Build through Turborepo, not `bun run --filter=@lostgradient/playground build`: Turborepo first runs the `metadata` tasks that write `components/core/.metadata/components.json`, and the static export fails without that file. The watch paths are this workspace, `components/*`, `packages/*`, `configuration/*`, `testing/testing/*`, and the root `package.json`, `bun.lock`, `bunfig.toml`, and `tsconfig*.json`. Preview builds for other branches are off. Run the same two commands from the repository root to deploy by hand.

The Cloudflare zone serves the apex from the Worker as a Custom Domain, redirects `www.cinder.website` to the apex with a single redirect rule, forces HTTPS, and sends `Strict-Transport-Security` from its security header setting rather than from the Worker.

The Vercel project that served the site before is retired; `static-host.json` keeps the routing format Vercel used because the Worker and the local static server share its parser.

## The Cinder MCP server

The same Worker serves the components' knowledge to coding agents at `https://cinder.website/mcp`, with no install. `POST /mcp` serves seven read-only tools over MCP's Streamable HTTP on both protocol lanes (2026-07-28 and 2025-11-25): `search_components`, `get_component` and `compare_components`, across Cinder core, Chat, Editor and Terminal, and `get_guidance` and `find_tokens`, which answer how to compose an interface and which token to use, `get_rule_guidance`, which answers whether Cinder already handles a Loupe rule (`UI-NNN`), and `list_decisions`, which lists what the owner and the audit already settled. `GET /mcp/server-card` describes the server. Every other path, and every other method on `/mcp`, is the static site's or answers 405. The tool names and their schemas are a public wire contract. There is no authorization: the server holds no credential or private data, and it refuses a request whose `Origin` is `null`, a plain `http:` page that is not loopback, or malformed.

The code is in `scripts/mcp/`. The Worker bundles each package's `./manifest` (its index) and reads one JSON file per component, which the static export writes to `build/mcp-knowledge/<package>/<id>.json`, through its asset binding. The export reads a component's schema, variables, examples and constraints through its package's `./<id>/schema`, `./<id>/variables`, `./<id>/examples` and `./<id>/constraints` exports, never by a path, and fails when two packages share a component id. A direct request for anything under `/mcp-knowledge` answers 404: only the tools read those files. A result names its package, the import specifier and `publishedVersion`: the package's latest version on npm, looked up when the export runs and recorded in `build/mcp-knowledge/packages.json`, or `null` when the package is unpublished (Terminal) or the registry could not be reached. The answers describe `main`, which may be newer than `publishedVersion`; the server's instructions and its card say so.

`get_guidance` and `find_tokens` read three more kinds of file the export writes under `build/mcp-knowledge/`: `guidance/index.json` and `guidance/<topic>.json`, and `tokens.json`. The guidance is projected from the documents Cinder's authors maintain, read through `@lostgradient/cinder`'s `./guidance` export, which core's `metadata` task writes with the brand book, the interface guide, the markup recipe, core's README and the archetype pages copied verbatim: `guidance-projection.ts` names, for each topic, the headings it is made of, and its text, its one-line summary, its page archetypes and the components it names all come from those sections. A relative link is reduced to its label, and a heading a topic names that a document no longer has fails the export. Page archetypes are the eight the brand book lists, each with its purpose, its components and its focal element. The tokens are the public registry of `@lostgradient/tokens` with each token's light and dark values from the evaluated shipped corpus, and a token's namespace is the first part of its path. Both results carry the version of `@lostgradient/cinder`, which ships the guidance and the tokens. Each token also carries `resolved`, its light and dark values with every `var()` chain followed and `rem` converted to `px` at a 16px root (`--cinder-text-xs` is 12px), and `readBy`, the ids of the components whose stylesheets read it. `get_component` carries `tokensRead`, the same relation from the component's side. Both come from each package's `./token-readers` export, which its `metadata` task derives from the CSS (`packages/component-tooling/scripts/lib/token-readers.ts`): the component's `.css` files and the `<style>` blocks of its Svelte files, every stylesheet they `@import`, and every shared foundation partial (`_input-frame.css` and the others) whose class the component's markup names. A token a stylesheet only declares is not a read.

`get_rule_guidance` answers from the `rules` the manifests carry (a component's own, and a package's from its `rules.meta.json`), and checks an ID against the Loupe rule index pinned in `@lostgradient/component-tooling` (`./loupe-rules.index.json`), which the Worker bundles. It serves each claim's owner, handling, option and note, never the test that shows the claim. A rule nothing claims is a success saying Cinder makes no claim; an ID the pinned index lacks is a tool error. `get_component` lists the component's claims in `rules`.

The settled decisions are the ledger `components/ui.decisions.json`, in Loupe's decisions schema and kept by the audit's flow, which core's `metadata` task copies verbatim to `.metadata/decisions.json` and exports as `@lostgradient/cinder/decisions`; the Worker bundles it. `get_component` lists, in `decisions`, those that concern the component, and `get_rule_guidance` those whose `rules` include the rule, each as the ledger holds it, every field of the entry, `meta` included. Which components a decision concerns is `scripts/mcp/decision-components.json`, a row for each decision id with component ids and an empty list for a decision that cuts across components, because the ledger names its subject in prose. The export fails, and a test fails, for a decision with no row, a row for a decision the ledger lacks, and a row for a component no package has. `list_decisions` lists every decision with its components and takes a `kind` (`owner`, `design`, `accepted-debt` or `reviewed`), so a cross-cutting decision is reachable.

`scripts/mcp/mcp-endpoint.integration.test.ts` runs the Worker's entry under workerd with exactly the compatibility date and flags `wrangler.jsonc` declares. The Worker needs no compatibility flag today; if a change makes it need one, the test fails until `wrangler.jsonc` declares it.

The Worker imports `components/*` (the manifests), `packages/backchannel`, `packages/backchannel-mcp` and `packages/component-tooling` (the pinned Loupe rule index), besides this workspace and the root `bun.lock` dependencies, so the watch paths above already cover it.
