# Cinder metadata implementation plan

A change should be authored once, reach every surface that uses it and avoid work in unrelated components. TypeScript owns what callers may pass. Svelte bindings and component logic determine what happens when callers omit a prop. Humans own serialization policy, constraints and explanatory prose. Generate the representations consumers need from those inputs once per affected component.

This plan covers the Cinder families, core, tokens, component tooling, examples, the playground, Interborough’s build and their existing verification and packaging paths. It ends with merged changes and a verified release tarball on a disposable runner. Publishing, deployment, a redesign of the component API and new permanent automation are outside scope.

## What owns each fact

| Authoritative input | Derive and keep | Delete once verified |
| --- | --- | --- |
| Exported TypeScript props, Svelte declarations and `$props()` bindings | Public `.types` declarations, private component facts, schema and playground controls | The playground’s second TypeScript walk, default merger and redundant private prop lists |
| Authored serialization restrictions, constraints, JSDoc and guidance | Narrow JSON schemas, unsupported reasons, A2UI catalog, documentation and guidance | Hand-copied literals only when extraction proves the same meaning |
| `*.example.svelte` filename, module metadata and executable body | Live loaders and public `<id>/examples` JSON with normalized code | Cinder’s committed `*.examples.json` copies, code write-back and duplicate metadata parser |
| Component `*.meta.json`, family membership, package dependencies and actual exports | Manifest, root exports, stylesheet ordering, compound relationships and exceptional scenario order | Rediscovering the inventory independently in each consumer |
| Token sources, component CSS, package rules and `components/ui.decisions.json` | Runtime token files, registries, variables, token readers, decisions and package-level rules | Core’s second scan of family CSS and reconstruction of each family entry |

Keep generated files that have real consumers. Keep the checked-in family map, root registries, generated README regions, compound map and Bureau catalog copy under their existing generation and drift checks. Keep `.types` and `.metadata` as reproducible, ignored outputs. Keep the public manifest, schemas, examples, variables, constraints, enhancements, token readers, guidance and decisions at their current subpaths. Never ship a private analysis record, a machine path or a dependency on the playground.

```text
Token sources → tokens#metadata → Interborough build and dev
                               → family generation → core catalog → packaging and static playground
Executable examples ────────────────────────────────────↑
Family facts + examples + live edits → playground pages, controls and previews
```

## Baseline and proof of improvement

The investigation at `0c30292c9f04950f49f464c7c0508ffd392e33e0` established the following reference points. Reproduce them on the actual merge base before changing code. Save the exact revisions, commands, environment, output inventories, differences and raw samples together in the delivery evidence. Reconcile inventory changes by ID. Counts below describe that revision and must never become hard-coded expectations.

| Probe on the reference revision | Observation |
| --- | --- |
| Join the public inventory from `component-families.ts` with executable files and committed scenarios by component and ID | 211 families, 260 public components, 237 example sets, 892 scenarios. All code matched after normalization. 101 scenarios across 78 components disagreed on descriptive fields. 83 sets used non-lexical order. |
| Compare `analyzeComponent` with generated schemas by prop | 2,835 props, 114 bindable. 592 matching defaults, 520 source-only, 32 schema-only, zero conflicting shared values. 768 unsupported entries. Missing in one projection does not imply a bug. |
| Time `ensureCinderGenerated()` cold and again in the same process, then independently time token generation and analysis of all components | 65.68 s cold, 0.12 s fresh, 3.62 s for tokens alone, 19.18 s for the separate analysis. These single samples cannot establish savings or total startup time. |
| Compare family outputs with core | 260 identical token-reader lists. 259 identical component entries. Core adds the enhancement path for `json-editor`. |
| Build both Interborough document graphs with token-only preparation substituted | 6,422 inputs, 1,275 outputs, no component metadata reads. A clean production entry point still requires proof. |
| Remove Button’s generated schema, then independently touch `families.json` | Direct freshness reported fresh in both probes. A Button README edit or a decisions edit invalidated the entire direct path. |

Capture the baseline before splitting the work. Each row is an independently verifiable change. The runtime owner integrates edits to `turbo.json` and recovery with the examples owner. The tooling owner integrates changes to the worker result format with the analysis owner.

| Change | Depends on | Evidence to close it |
| --- | --- | --- |
| A. Unify scenarios | Baseline | Scenario diff and consumer checks |
| B. Narrow runtime preparation | Baseline | Cold build, dev first document and full recovery |
| C. Skip empty workers | Baseline | Partition counts and failure tests |
| D. Assemble family results | A, B, C | Direct, Turbo and packed artifact comparisons |
| E. Pilot shared analysis | C | Five component comparisons and invalid input cases |
| F. Switch all readers | D, E | Full inventory comparison and declaration checks |
| G. Refresh affected consumers | F | Mutation matrix, real preview timings and clean rebuild parity |

A, B and C can proceed in parallel. E can run alongside D. Merge the producer and reader changes for each row together so that every intermediate revision builds.

### How to measure

Use pushed revisions on the same disposable Sprite or matched CI runners, with identical toolchain, lockfile where unchanged, resources, test data and cache policy. Follow the repository’s Sprite instructions, including `CI=true`, dropped capabilities and credentials supplied through the existing wrappers. Separate cold output trees, fresh no-ops and cache restores. Run the actual entry points. Record task execution versus replay, workers, analyzed IDs, files rewritten, elapsed time and peak resident memory. Count dispatches where workers start and record IDs where type extraction actually runs. Compare output hashes and write events separately so a rewrite of identical bytes is visible. Use temporary `.bench.ts` measurements outside production and keep timing assertions out of tests.

Run five paired trials per build or startup case, alternating revision order. Also repeat the unchanged base against itself to measure noise. For interactive cases collect at least 20 alternating edits of each kind per revision. Start at the file write and stop when the requested changed value appears in the rendered page. Record median and p95, separating watcher, analysis, bundling and rendering. A reload notification alone proves nothing.

| Case | Required work count | Time to compare |
| --- | --- | --- |
| Clean direct and Turbo Interborough builds | Zero family or core catalog tasks or writes. Both document graphs present. | Full build, including preparation |
| Cold direct recovery and cold per-family Turbo generation | Zero empty workers, zero core reanalysis or family CSS rescans | Each path separately, including assembly |
| Fresh direct recovery and restored Turbo outputs | Zero generators on a fresh direct call. Restored outputs usable without repair. | Fresh check and restore separately |
| Prepared playground and first component request | Zero repeat Cinder type analyses | Launch through first usable preview, also measured from a clean checkout including preparation |
| Example body or title edit | Zero type analyses, one affected scenario and its consuming views | Edit to visible change |
| Button prop edit and shared type edit | Each affected component once, zero unrelated analyses | Edit to updated controls, documentation and preview |

For this comparison, calculate noise for each metric as the median absolute difference between repeated, matched base runs. For p95 use repeated batches of edits. Report base, candidate, delta, percentage, noise and work counts per case. The proposed speed criterion is a median reduction larger than noise for clean Interborough builds, cold per-family generation, prepared playground startup and both edit cases. Require at least four wins in five paired build or startup trials for those targets. No other median, edit p95 or peak memory may regress beyond its measured noise. Investigate a miss before claiming a win. Structural counts and output equivalence must pass independently.

## Implementation sequence

### Make the executable scenario canonical

The examples owner extends `packages/component-tooling/scripts/check-component-examples.test.ts` with a title-only mismatch that the current code check misses. Compare the 101 disagreements field by field against the rendered behavior. There are five titles, 100 descriptions and one featured flag, with overlaps. For example, `form-actions/basic` renders Cancel and Connect while its JSON describes Reset and Save. Resolve `combobox/disabled` explicitly because its featured flag affects selection. Record each accepted change by ID, field, before, after and reason. Preserve any useful wording in the module before removing a copy.

Move the pure reader from `applications/playground/src/example-metadata.ts` into component tooling beside `exampleCodeFromSource`. Read each file once. Derive ID from filename, title, description and featured from the module, and copyable code with the existing module and harness stripping. Use lexical order unless an authored `exampleOrder` in `<id>.meta.json` lists the exact permutation. Teach `lib/component-meta.ts` and its generated authoring schema about this optional field. Keep it out of the public manifest. Preserve the playground’s independent featured selection and navigation order. Derive the package import and component name from the owning package and component.

Generate `.metadata/<id>/examples.json` in core using `cinderExampleRoots`. Add the executable files as explicit core metadata inputs and direct freshness inputs. Do not add a workspace dependency on `@lostgradient/examples`, which already depends on Cinder. Derive `hasExamples` and its path from the emitted artifact. Move coverage and validation to the join in `check-component-examples.ts`. Reject malformed metadata, duplicate IDs, orphaned scenarios and invalid order. Exercise add, delete and rename, including the last example disappearing.

Before deleting files, trace `git grep -n -F '.examples.json'` and `git grep -n -F './*/examples'`. Move markup reference, design previews, declared-example tests, documentation, family tests and any private importers to the shared reader or the generated Cinder export. Move cross-workspace tests into the examples workspace where required. Remove obsolete family export patterns and their `extract-families.ts` template entries together. Private manifests must only advertise artifacts present in that family. Delete Cinder’s 237 committed copies and its `syncExampleCode` write-back. Keep the existing write-back for Chat, Editor and Terminal while their local contracts require it.

Pass when the ID sets match exactly, code is identical, all remaining field differences match the reviewed corrections, and package order, preview selection, SSR, copied code and knowledge export agree on their shared fields. A title-only edit must change the public artifact on both direct and Turbo paths. A second generation must produce identical bytes.

### Prepare only the files a consumer reads

The runtime owner reuses `@lostgradient/tokens#metadata` and `TOKENS_GENERATED_OUTPUTS`, including the registry re-exported from Cinder’s root. In `components/core/scripts/ensure-cinder-generated.ts` separate token preparation from full catalog recovery using the existing process lease. In `applications/interborough/scripts/build.ts` request tokens. Narrow `@lostgradient/interborough#build` and `#dev` in `turbo.json` after tracing both graphs and dev startup. Preserve `transit`, other proven prerequisites and declaration ordering. Narrow token task inputs to actual token sources, tools and configuration. Do not change every `^metadata` edge globally.

Replace newest-input versus oldest-output as the sole proof of freshness. Match each producer’s input paths and contents, including family membership, generator sources and raw scenarios, with its expected output inventory. Reuse task hashes under Turbo. For direct recovery persist the corresponding evidence with ignored outputs outside the published tree, recording success last. Handle missing sidecars, renames, deletions and preserved timestamps. Recheck under the existing lease. Make Turbo and direct generation produce the same evidence so a restored catalog passes the direct check. An interrupted or overlapping generation must never mark a partial result fresh.

Update `scripts/cinder-generated-consumers.test.ts` and `scripts/cinder-generated-recovery.integration.test.ts`. Run the real build with no preparation injection from a clean checkout. Both browser and authenticated graphs must load, with no family or core `.metadata` created. Start dev and serve the first document under the same conditions. Keep full cold-recovery assertions on real playground preparation and `scripts/pack-cinder-release.ts`, including a missing Button schema and changed family membership. Verify the real `testing/testing/src/browser/playground-metadata.ts` entry point. Retain full preparation for design capture, release and other direct readers until separately proven. A token edit must refresh both paths. A documentation-only edit must never regenerate tokens.

### Eliminate redundant generation

The tooling owner changes `generate-component-metadata-parallel.ts` to dispatch only nonempty partitions. Preserve stable ordering, cancellation, worker isolation and checks for missing, duplicate or failed results. Test empty input, one, two and uneven sizes. At the reference inventory an uncached per-family run should launch 235 populated partitions instead of 422 slots, 187 of them empty. Direct `--families` already batches all families into one worker pass. Measure it separately.

In `generate-component-artifacts.ts`, `generate-manifest.ts` and `lib/token-readers.ts`, join family `components.json` and `token-readers.json` by ID. Remove core’s repeated per-component discovery and CSS parsing. Use the declared ID set for global reference checks, including `avoidWhen` alternatives. Preserve duplicate and missing ID failures, ordering, constraints, package rules, foundation and token contributions, guidance, decisions and A2UI. Apply core-owned example and enhancement paths at assembly. For `json-editor`, verify the manifest’s metadata path and import the packed enhancement through its vendored source path so its relative imports resolve.

Build and validate a complete result before replacing live files. Write only changed bytes, remove obsolete artifacts and retain the last complete generation on failure. Require byte-identical public outputs across clean direct, cold Turbo, warm restore and a second generation at the same revision. Compare with the base allowing only reviewed field changes. Compare parsed output as well so a changed default, absent field or reordered list has a readable diagnosis.

### Derive two views from one component analysis

The analysis owner starts inside `packages/component-tooling/scripts/generate-component-schema.ts` and its worker result contract. Keep TypeScript projects isolated per component so traversal order cannot change the schema. Extract the useful Svelte and TypeScript readers from `applications/playground/src/analyze.ts`. In one family pass retain the public prop shape, binding name, optionality, type, documentation, bindability, default provenance, unsupported reason and files that contributed to the result. Keep a private, serializable record per component in a family-level `.metadata/component-facts.json` keyed by ID. Exclude it from core copying and release staging. Generate schemas and playground controls as separate projections. A valid callback or snippet may have no JSON representation.

Expose a default as a value only when statically justified. Distinguish literals and safe constants from bindable empties, contextual behavior, explanatory prose and preview seeds. Retain explicit restrictions on serialization. Capture the existing final playground view after `mergeGeneratedSchemaMetadata` as well as the raw analysis and published schema. Explain all one-sided defaults by category and fail on an unexplained loss or new literal. Probe requiredness, bindability and the compound marker as well as values. A required unsupported snippet can affect page structure even when it never becomes a control.

| Pilot | Required comparison |
| --- | --- |
| Button | Preserve discriminated link and button props, literal choices, icon-only constraints and contextual variant and size behavior. |
| AvatarGroup | Resolve `maxVisible` to 5. Keep the prose about overlap out of executable CSS values. |
| Grid | Preserve inherited attribute filtering, positive integer restrictions and the children snippet without a curated schema type. |
| Modal | Retain chrome and accessible naming constraints, including alert-dialog combinations. |
| DataTable | Preserve generics, snippet parameters and callback types, including unsupported reasons in JSON. |

First run the pilot alongside the old readers in a comparison test. Require field-by-field equivalence or a named correction, including negative fixtures for invalid inputs. Repeat for the full inventory in isolation, shuffled and in normal order, including the Linux `Input.id` resolution case. Check compound and compose-only routes. Route Chat, Editor and Terminal through the same extractor for their own sources without publishing private files.

Only then switch `playground-server.ts` and static export, remove production reanalysis, `mergeGeneratedSchemaMetadata` and the redundant playground project cache. Move relevant analyzer tests to the owning extractor. Remove the playground’s `ts-morph` dependency only if it has no remaining importer. No permanent dual readers.

Review `*SchemaProps` individually. Of 77 declarations, 21 names appear in the root barrel and more are reachable through subpaths. Remove a private duplicate only after proving identical inference, no consumer and no declaration or export change. Keep genuine allowlists and public types. Keep `components/core/src/api-contract.test.ts` and its independently authored 39-component contract and computed-path selection. Generating those expectations from the same reader would hide regressions.

### Refresh affected consumers

The playground owner changes `file-watcher.ts`, `manifest-cache.ts`, `discover.ts`, `component-sources.ts` and `playground-server.ts` to invalidate by component and input kind. Use the recorded source dependencies, family membership, compound relationships and example ownership. Reuse existing change generations and coalescing. Publish only results belonging to the current generation. Read through the same projection for live and static output, including raw artifact views. Do not require a manual metadata command after saving.

| Change | Refresh | Must stay untouched |
| --- | --- | --- |
| Example source or module | That scenario, loader, consuming pages, documentation and featured preview | Every component type analysis |
| Component prop, binding or imported type | The changed component and proven reverse dependents, their schemas, controls and rendered consumers | Unrelated component facts |
| CSS, token, guidance or decision | Corresponding styles, readers, theme or documentation consumers | Type analysis unless a type input also changed |
| Addition, removal, rename or membership change | Discovery, paths, navigation, affected owners and dependent views | Unaffected records when ownership is known |

Test atomic saves, overlapping edits, an older result resolving last, delete and recreate, parse failure and successful recovery. Serve the last complete view with a visible error until repaired. Invalidate broadly when ownership is unknowable and make that case observable. Count metadata work separately from any remaining whole-site Velveteen bundle rebuild. Compare the final dev response, rendered preview, schema, examples and docs with a clean reconstruction after every mutation. Verify transitive styles, lazy loading, featured SSR and static nonempty pages.

## Verification and delivery

Use the pinned Bun and `bun install --frozen-lockfile` from the repository root. Stop on a nonzero exit, correct the cause and rerun the affected checks. Use `bun run preflight` after manifest changes. Each owner first demonstrates the failing case or baseline work count, then runs the corresponding focused checks below against prepared inputs. Keep new regression cases in the existing suites. Verify exit status and the selected cases. A filtered pass only covers its named scope.

```sh
# Examples and metadata ownership
(cd packages/component-tooling && bun ../../scripts/bun-test.ts scripts/check-component-examples.test.ts scripts/lib/component-example-code.test.ts)
bun packages/component-tooling/scripts/convert-component-metadata.ts --check
bun packages/component-tooling/scripts/derive-families.ts --check
bun applications/playground/scripts/generate-compound-families.ts --check
(cd applications/playground && bun ../../scripts/bun-test.ts --conditions browser --conditions svelte src/declared-examples.test.ts src/example-metadata.test.ts src/component-documentation.test.ts)

# Runtime and generation
bun scripts/bun-test.ts scripts/cinder-generated-consumers.test.ts
(cd packages/component-tooling && bun ../../scripts/bun-test.ts scripts/generate-component-metadata-parallel.test.ts scripts/generate-manifest.test.ts)

# Analysis and public types
(cd packages/component-tooling && bun ../../scripts/bun-test.ts scripts/generate-component-schema.test.ts scripts/fixtures/schema-fallback/schema-fallback.test.ts src/schema-types.test.ts)
(cd components/core && bun ../../scripts/bun-test.ts --conditions browser --conditions svelte src/api-contract.test.ts src/exports-surface.test.ts src/root-type-exports.test.ts)

# Incremental refresh
(cd applications/playground && bun ../../scripts/bun-test.ts --conditions browser --conditions svelte src/file-watcher-invalidation.test.ts)
(cd applications/playground && bun ../../scripts/bun-test.ts --conditions browser --conditions svelte src/playground-server.test.ts)
```

The coordinator runs `with-turborepo-cache bun scripts/chef/focused-checks.ts` for each candidate, obtains independent review, corrects findings and pushes the stable revision. Preview shared tooling and public surface checks with `with-turborepo-cache bun scripts/chef/targeted-run.ts --worktree . --ref "$(git branch --show-current)" --dry-run` on the pushed branch. Use the repository’s reviewed dispatch procedure for the selected checks. A preview supplies no passing evidence. Run process-spawning tests, full generation, builds, benchmarks and browser checks only on a disposable Sprite or CI. Use independent clean trees for each cold case, including direct build, Turbo build and packaging. Run the other checks with prerequisites prepared.

```sh
# Graph and real entry points
with-turborepo-cache bunx turbo run build --filter=@lostgradient/interborough --dry=json
with-turborepo-cache bunx turbo run dev --filter=@lostgradient/interborough --dry=json
bun run --filter=@lostgradient/interborough build
with-turborepo-cache bunx turbo run build --filter=@lostgradient/interborough
with-turborepo-cache bunx turbo run dev --filter=@lostgradient/interborough
with-turborepo-cache bunx turbo run dev --filter=@lostgradient/playground

# Run this line in three separate processes on cold, prepared and restored trees.
# Expect generated to be true, false and false respectively.
bun -e 'import { ensureCinderGenerated } from "./components/core/scripts/ensure-cinder-generated.ts"; const start = performance.now(); const generated = await ensureCinderGenerated(); console.log({ generated, ms: performance.now() - start })'

# Isolated token timing, family graph and playground prerequisites
bun run --filter=@lostgradient/tokens metadata
with-turborepo-cache bunx turbo run metadata --filter=@lostgradient/cinder...
with-turborepo-cache bunx turbo run metadata --filter=@lostgradient/playground...
bun packages/component-tooling/scripts/generate-component-artifacts.ts --check
bun packages/component-tooling/scripts/generate-root-registries.ts --check

# Recovery, task inputs and artifact generation
bun scripts/bun-test.ts scripts/cinder-generated-recovery.integration.test.ts scripts/playground-metadata.integration.test.ts scripts/task-cache.integration.test.ts
(cd components/core && bun ../../scripts/bun-test.ts scripts/ensure-cinder-generated.integration.test.ts scripts/ensure-cinder-generated.slow.test.ts scripts/markup-reference.integration.test.ts scripts/design-system/previews.slow.test.ts)
(cd packages/component-tooling && bun ../../scripts/bun-test.ts scripts/generate-component-metadata-parallel.integration.test.ts scripts/component-artifact-operations.integration.test.ts)

# Workspace validation and real playground surfaces
with-turborepo-cache bunx turbo run lint typecheck test --filter='./components/*' --filter=@lostgradient/component-tooling --filter=@lostgradient/playground --filter=@lostgradient/interborough
bun run --filter=@lostgradient/playground test:slow
bun run --filter=@lostgradient/playground test:browser
bun run --filter=@lostgradient/playground build
bun run --filter=@lostgradient/playground test:production
```

Run persistent dev commands in a separate session and stop them after the first document and edit probes. Verify that the watcher handles edits without a process restart, including under the playground’s `bun --watch` entry point. For cold generator measurements use a fresh empty local cache with remote reads disabled on the runner, and verify misses. For the cache case rerun the same Turbo command with its cache intact after removing just its outputs in the disposable tree. Verify a hit, exact restored files and a usable downstream read. Repeat with each mutation and verify which tasks actually execute. Include the playground production case count, build digest and exit status.

For the release comparison set `VERSION` to the same valid test version on both revisions and pin `MARKDOWN_VERSION` to one available published version. Record both versions with the comparison. Do not publish. Run in a fresh shell with failure propagation.

```sh
set -eu
output=$(mktemp -d)
bun scripts/pack-cinder-release.ts --package cinder --version "$VERSION" --markdown-version "$MARKDOWN_VERSION" --outdir "$output"
set -- "$output"/*.tgz
test "$#" -eq 1
test -f "$1"
bun scripts/verify-cinder-release.ts cinder "$1"
```

Compare unpacked paths, export targets, declaration signatures, normalized metadata and asset hashes by subpath. Account explicitly for removed authoring files, changed implementation source and the reviewed field corrections. Resolve each advertised artifact inside the tarball. No missing import, stale path, private record or unexplained difference passes.

Close each batch with its revision, measured result, parity diff and checks. Keep evidence for unchanged inputs only. If the approved differences, work counts or speed criteria fail, isolate the first differing producer on the same base and keep the prior reader until corrected. Revert a landed producer and dependent consumer together if they can no longer read the same artifacts. Finish with one integrated comparison on the final revision. Do not introduce an extra CI job, timing threshold in a test, permanent comparison pipeline or compatibility layer.

## Measured results

The Interborough builds now prepare tokens alone. Both document graphs load with zero family or catalog writes. Cold family generation starts 235 populated partitions and skips 187 empty slots. Core joins the family outputs, including the JSON editor enhancement, without reanalyzing the component or reading its CSS again. Restoring all 213 cached tasks recovered 2,154 files and required no generator on the next direct check.

The comparisons below use pushed checkpoints on disposable Linux runners with Bun 1.4.4, Node 24.22.1 and `CI=true`. Five paired builds or launches include five repeated controls. Noise is the median absolute difference between those controls. Wins count pairs in which the candidate used less time or memory. Timings are in milliseconds. The build control was `ce5660a84b`. Candidates were `656ef7c398` for Interborough, `83e0f8147a` for generation and recovery, `fe4c660c32` for prepared startup and `e79d0875c6` for clean startup. Both clean launch paths ran 216 uncached tasks.

| Measurement            | Base      | Candidate | Change     | Change (%) | Noise    | Wins |
| ---------------------- | --------- | --------- | ---------- | ---------- | -------- | ---- |
| Direct Interborough    | 106250.54 | 49745.08  | -56505.47  | -53.18     | 3239.17  | 5/5  |
| Turbo Interborough     | 238353.95 | 57151.50  | -181202.45 | -76.02     | 6308.90  | 5/5  |
| Direct generation      | 62575.42  | 49736.17  | -12839.25  | -20.52     | 1179.32  | 5/5  |
| Fresh verification     | 120.59    | 336.62    | 216.03     | 179.14     | 5.05     | 0/5  |
| Cold family tasks      | 165976.61 | 193423.39 | 27446.78   | 16.54      | 10307.40 | 0/5  |
| Turbo restore          | 1787.47   | 1468.13   | -319.34    | -17.87     | 628.02   | 4/5  |
| Verify restored files  | 93.96     | 294.39    | 200.42     | 213.30     | 8.26     | 0/5  |
| Prepared playground    | 57027.10  | 37913.30  | -19113.80  | -33.52     | 1176.37  | 5/5  |
| Clean playground       | 242693.05 | 270292.04 | 27598.99   | 11.37      | 9324.68  | 0/5  |
| Prepared first request | 756.36    | 746.32    | -10.04     | -1.33      | 47.19    | 4/5  |
| Clean first request    | 933.60    | 926.61    | -7.00      | -0.75      | 180.65   | 2/5  |

### Editor feedback

The browser timed 20 edits per case from the file write until the new value appeared, including reload, request, response and rendering. The control was `ba8f6e66e5`, the candidate `656ef7c398`. Noise for these measurements is the difference between the two ten-edit control batches. Each p95 is one nearest-rank value over all 20 edits, so there is no paired win count for it. The times include the browser reload and are still measured in seconds even after the improvement.

| Measurement          | Base     | Candidate | Change    | Change (%) | Noise    | Wins  |
| -------------------- | -------- | --------- | --------- | ---------- | -------- | ----- |
| Example title median | 36914.90 | 28741.96  | -8172.94  | -22.14     | 931.10   | 20/20 |
| Example title p95    | 41692.70 | 32374.20  | -9318.50  | -22.35     | 2988.05  | n/a   |
| Example body median  | 36639.69 | 30107.94  | -6531.75  | -17.83     | 394.67   | 19/20 |
| Example body p95     | 39229.95 | 33441.32  | -5788.63  | -14.76     | 1234.62  | n/a   |
| Button prop median   | 36926.33 | 19366.13  | -17560.20 | -47.55     | 51.22    | 20/20 |
| Button prop p95      | 39128.54 | 20355.88  | -18772.66 | -47.98     | 10235.64 | n/a   |
| Shared type median   | 36787.97 | 21567.73  | -15220.25 | -41.37     | 2514.05  | 20/20 |
| Shared type p95      | 41268.07 | 22578.63  | -18689.44 | -45.29     | 13266.33 | n/a   |

An example edit performed zero component analyses. A Button type edit reanalyzed the seven affected components once each. Atomic replacements, overlapping saves and a malformed edit followed by repair kept the same server alive. The malformed edit surfaced an error and preserved the last usable preview.

### Theme builder responsiveness

The theme builder measures a separate interaction from editing a component file. Chromium starts the clock at input, clicks Apply and waits for the new preview to paint. After each sample, it verifies that the draft advances one revision, palette fitting finishes, and the committed row and applied preview agree. Adjacent colors can fit to the same accessible solid. Waiting for a second visible color change after Apply would miss a correct commit.

On `958810ede8`, both editing cases used three warmups and 20 measured edits each. The p95 is the nineteenth sorted sample. Cold-start observation runs from before the first script through draft, preview and checks readiness. The existing limits remain unchanged.

| Browser measurement                        | Result   | Limit  |
| ------------------------------------------ | -------- | ------ |
| Radius input to paint, p95                 | 155.8 ms | 200 ms |
| Accent input to paint, p95                 | 158.1 ms | 200 ms |
| Longest ordinary cold-start task           | 98 ms    | 200 ms |
| Longest cold-start task at 4× CPU slowdown | 524 ms   | 600 ms |

The same development build passed delayed-stylesheet probes at 375, 800 and 1280 pixels. Each width covered a direct load, navigation before hydration and navigation after hydration. All 539 sampled visible frames were styled. A direct load held first contentful paint until the stylesheet arrived. Client navigation kept the originating page visible until the new route was ready.

### Peak memory and tradeoffs

Peak resident memory is in MiB. The direct Interborough build and fresh checks used more memory than their control noise. Both playground launches used about half as much.

| Measurement           | Base    | Candidate | Change   | Change (%) | Noise  | Wins |
| --------------------- | ------- | --------- | -------- | ---------- | ------ | ---- |
| Direct Interborough   | 1442.63 | 1497.80   | 55.17    | 3.82       | 27.57  | 1/5  |
| Turbo Interborough    | 1496.10 | 1457.88   | -38.22   | -2.55      | 17.70  | 3/5  |
| Direct generation     | 437.86  | 481.77    | 43.90    | 10.03      | 66.64  | 0/5  |
| Fresh verification    | 40.89   | 103.40    | 62.51    | 152.89     | 0.18   | 0/5  |
| Cold family tasks     | 378.67  | 360.47    | -18.20   | -4.81      | 43.42  | 4/5  |
| Turbo restore         | 212.46  | 211.46    | -1.00    | -0.47      | 6.33   | 2/5  |
| Verify restored files | 89.61   | 103.72    | 14.11    | 15.74      | 1.90   | 0/5  |
| Prepared playground   | 3393.53 | 1727.36   | -1666.17 | -49.10     | 81.49  | 5/5  |
| Clean playground      | 3284.92 | 1736.24   | -1548.68 | -47.15     | 103.22 | 5/5  |

Cold per-family generation missed its target in all five pairs, and the clean playground launch also slowed. Direct freshness verifies the contents and inventory of both inputs and outputs. A later probe at `8226ce4dbb` took 235.57 and 232.71 ms on two fresh checks, with zero writes. Those two probes are separate from the five-pair results. Removing the DOM type library changed nine public projections. The accepted tradeoff keeps the type library, isolated workers and content checks. These slower paths remain measured misses.

### Output comparison

At the measured inventory, 237 executable example sets supplied all 892 scenarios with identical normalized code. The review reconciled 106 differing fields across 101 scenarios and preserved 83 non-lexical orders. The public examples changed in 92 fields across 87 scenarios, including two additional description corrections. No non-example public metadata changed. The five pilot components and the full set of 260 public and 12 private components kept separate schema and playground views. The declaration audit retained 21 public schema prop types, 56 more present in declaration output and two supporting types.

The package comparison removed 711 copies of authored scenario files and retained 1,298 export targets. The installed consumer resolves the JSON editor enhancement. A second pack in an unrelated checkout produced the same tarball digest after removing machine paths from generated module comments. Private component facts and recovery records stay outside the tarball.

### Forwarded props in the playground

A public wrapper can bind some props itself and pass the remaining ones to a single local component. When the wrapper spreads that rest object directly onto its only child, the analyzer uses the child's bindings for forwarded defaults. The wrapper's public type determines which props are eligible. The wrapper owns binding permissions, and an explicit attribute after the spread overrides that input. The child is a dependency, so editing it invalidates the wrapper. Multiple children, indirect expressions and multiple spreads do not establish an unambiguous source for defaults.

The Select split moved most of its bindings to SelectControl. This rule retained all 32 original Select controls in declaration order. The comparison across 272 components also exposed two existing omissions. ReviewEditor now describes 17 props instead of three, including its required `id` and its `mode`, `placeholder` and `snapshotMode` defaults. JsonSchemaEditor now describes 15 instead of one, including its required `id` and its `readonly` and `variant` defaults. Both keep their original bindable props. These corrections affect playground metadata only. All 272 generated JSON schemas matched the pre-split comparison.
