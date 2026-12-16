# Capture

Start with the [hosted scoped comparison](#scoped-comparisons) for merge evidence. The scheduled `main.yml` run covers the full nightly browser suites. Use [GitHub Actions](#on-github-actions) or a Sprite for broad captures.

## Local capture

For a quick capture of one named specification, run this from `applications/interborough` in the checkout under review after `bun install --frozen-lockfile`. Choose a pattern that matches one specification filename.

```sh
bun scripts/design-review-capture.ts --grep '<named spec>'
```

The flags below also apply to captures on a Sprite.

- `--shard` captures one shard of the specifications the other flags chose (whole files, planned by weight in `scripts/design-review-shards.ts`), for the workflow's matrix; a local run never needs it. A shard the filter does not reach exits 0 with nothing captured.
- A lost host or browser stops a broad capture, which exits 1 and names it. `cases.json` lists every selected case as passed, failed, skipped, lost to the infrastructure or never started. To finish it, run the same arguments on the same clean commit with `--resume <that capture>` and a new `--out`: finished cases whose files are intact are copied, the rest run on a fresh host, and a product failure stays failed. Another revision, scheme, data, selection or `--expect` file is refused. A case that needs state an earlier case of its file left on the host can fail when resumed alone; capture that file again in full.
- Every capture at 1280 is repeated at 1920 by 1080 (`tests/e2e/design-review-capture.ts`), as every phone capture is repeated at 320 by 640, so no specification lists 1920 itself.
- Files are named `<spec>--<world>--<route>--<tab>--<state>--<width>--<scheme>.png`, where the world is `sample-world`, `stress`, `first-run`, `plugin-pages` or `e2e-host` (the main end-to-end host, as the view states read it). A capture that resolves to a name another capture of its process already wrote fails its test, and the merge fails on a file two captures claim.

- `--out` defaults to `<repository>/tmp/design-review/<time stamp>`, which Git ignores.
- `--scheme` defaults to `both`, which runs the specifications twice, once per color scheme, through Playwright's `colorScheme`.
- `--data` chooses the content the pages hold. `showcase` captures every route with believable content (`tests/e2e/00-showcase.spec.ts`) and the shell's chrome in each form (`tests/e2e/shell-chrome.spec.ts`), the search palette (`tests/e2e/shell-search.spec.ts`) and Home on a fresh installation (`tests/e2e/first-run.spec.ts`), then the rest of `SHOWCASE_SPECIFICATIONS` in `scripts/design-review-capture.ts` (settings, schedules, health, hooks, chat and run state specifications, among others), which includes `15-view-states.spec.ts`; `stress` captures the pathological seed and the view states (`responsive.spec.ts` and `15-view-states.spec.ts`); `both`, the default, runs every specification in `SHOWCASE_SPECIFICATIONS` plus the stress specifications `responsive.spec.ts` and `15-view-states.spec.ts`.
- `--specs responsive` captures the stress-seeded pages on every tab and `--specs states` captures the view states. It narrows the stress data, so on its own it means `--data stress`, and it is refused with `--data showcase`.
- `--expect <expected.json>` holds the run to the states an issue's design rows declare: `bun scripts/design-review-rows.ts --manifest <rows.resolved.json> --out <expected.json>` writes the plan (route, state, theme and width, widest first, 1920 included). Each planned capture that `manifest.jsonl` does not show is named on standard error, `summary.json` records `coverage`, and the run exits 1; `bun scripts/chef/design-rounds.ts dispatch` counts a round only when the coverage is complete. The specifications must capture at the plan's widths, so a plan with 1920 fails until a specification does.
- The plan (version 2) also carries each declared state's physical viewport witnesses. With `--expect`, the capture first runs each witness's specification alone with its literal title, escaped and anchored, as the `--grep`, in the profile's theme; a title that selects no test or more than one fails. The test asserts each named target (a `data-testid`, or `role:<role>:<exact name>`) is wholly inside the viewport before it screenshots, scrolling the outlet first only when the profile says `outlet`. The witness runs write into the capture's `witnesses/` directory, cleared first, so a broad run's frame of the same slug or an earlier run's frame can never stand in for one. Coverage then requires an actual `witnesses/screens/*.png` viewport frame, not a `.full.png`, from a run that selected exactly one test and passed, recording that witness for the declared source, world, state, width and theme, and `viewport-witnesses.json` lists each row and profile with its frame. With `scrolling: outlet` the test scrolls once, to the first target, and every target must then sit in that one frame. `--narrow` runs only the witnesses and skips the broad schemes; its coverage expects no broad captures, so `design-rounds.ts dispatch` refuses it as a round.
- `--grep` is Playwright's title filter. Responsive tests are titled by route pattern (`/agents/:agent fits at…`), and view-state tests by view name (`agents is empty at 375 pixels…`), so a broader hosted filter such as `--grep 'agents'` takes both for the agent pages. Playwright matches the full title, which begins with the file name, so never anchor a pattern with `^`; a filter that matches nothing exits 1 with no captures.

The capture refuses (exit 2) when the end-to-end port, 7399 unless `INTERBOROUGH_E2E_PORT` says another, is already taken, because Playwright would otherwise reuse whatever server holds it, which on a shared host can be another checkout's build. Set `INTERBOROUGH_E2E_PORT` to a free port with six free after it, at least seven away from any other session's.

Exit 0 means at least one capture was written, 1 means none was, and 2 means bad usage or a taken port. `summary.json` records each scheme's Playwright exit code; `clean: false` means a specification failed, and its screenshots are still there.

## On GitHub Actions

For a hosted capture, dispatch `.github/workflows/design-review-capture.yml` from the branch under review. It runs the same command in the Playwright image the end-to-end job uses, so fonts are Linux's. An unfiltered capture is about a thousand tests per scheme, more than one runner has time for, so each scheme runs as six shards in parallel, each uploads its own artifact for a day, and a last job merges them (`scripts/design-review-merge.ts`) into one directory and uploads it for three days:

```sh
gh workflow run design-review-capture.yml --ref <branch> -f grep='/agents' -f scheme=dark -f data=showcase
gh run list --workflow design-review-capture.yml --branch <branch> --limit 1 --json databaseId,url
bun scripts/chef/wait-run.ts <run id>
gh run download <run id> -n design-review-capture-<run id> -D tmp/design-review/<run id>
```

The inputs are `grep` (empty by default: no `--grep`), `scheme` and `data` (both `both` by default). The artifact is named `design-review-capture-<run id>`, and holds the screenshots, one `manifest.jsonl`, one `summary.json` and the geometry report, which covers every shard. The merge job's conclusion is the run's verdict: it fails when a planned shard is missing, nothing was captured, two captures share a file, or a screen exists in one scheme and not the other. A specification that fails its own assertion keeps its captures and shows as `clean: false` in `summary.json`, which does not fail the merge. Dispatching by name needs the workflow file on `main`.

### A named capture with declared coverage

For a case that exists only on the candidate, or that the merge base fails, declare what the capture must show: add `-f specification=<name.spec.ts> -f case='<exact title>' -f data=<showcase or stress> -f ref=<sha>` and `-f expectation=<JSON>` naming `version` 1, the same specification, case and data, the `schemes`, the `widths` and each state's `route`, `state` and `tab` when it has one. The run renders an archive of that revision. `summary.json` then holds `coverage`, complete only for a clean run with every declared screen captured once. `bun scripts/chef/design-rounds.ts dispatch --branch <branch> --capture <directory> --head <sha>` accepts it for that revision alone. It does not replace a comparison where one is required.

## Scoped comparisons

Use the hosted comparison for diff-based implementation review and landing. Pass the exact candidate commit and name one specification for the changed interface paths. Keep the emitted `scope.json` with its own `diff-report.json`.

```sh
gh workflow run design-review-compare.yml --ref <branch> -f ref=<sha> -f specification=<name.spec.ts> -f scheme=light -f data=showcase
gh run download <run id> -n design-review-compare-<run id> -D <comparison directory>
bun scripts/chef/design-rounds.ts dispatch --branch <branch> --diff <comparison directory> --head <sha>
```

One job follows the captures. It merges both revisions, publishes them as `design-review-capture-<run id>-base` and `-head`, and compares them as `design-review-compare-<run id>`; the called capture workflow merges nothing for a pair.

A comparison with no changed interface path is a control: any pixel difference fails it, unless a change is declared as below. When an intended change to the showcase data (a fixture and its assertions) should change the screens, add `-f intent=expected-fixture-change` with `data=showcase`. The changed screens are then published for independent review, and a run with no changed screen, or with an added, removed or resized one, still fails. The declaration is enforced the same way when the candidate also changed an interface path. A same-revision control cannot declare a change. `scope.json`, `diff-report.json` and `review-input.json` each record the `comparisonIntent`.

Wait for a passing run before downloading. Give the reviewer `review-input.json` and only the images printed by the dispatcher. For `changed`, open the three crops. For `added` or `removed`, open the available after or before image. For `resized`, open both whole images. When `autoPass: true` produces `AUTO_PASS: no screen changed; dispatch no reviewer`, skip the dispatch and spend no round. Separate design-row, viewport-witness and independent release checks use their own evidence.

For changes under `components/*/src`, also collect the [focused fixture comparison](#focused-fixture-comparisons). Review and record any fixture differences even when this Interborough comparison auto-passes.

For the narrow second round, run the hosted comparison again at the corrected head with the same specification, scheme, and data. Keep its comparison against `main` for landing. Compare the two runs' head captures for the reviewer. Check each `capture-source.json` for its exact head and matching specification, scheme, data, source mode, and Chromium rasterization flag.

```sh
gh run download <first run id> -n design-review-capture-<first run id>-head -D <first capture>
gh run download <corrected run id> -n design-review-capture-<corrected run id>-head -D <corrected capture>
bun scripts/chef/design-capture-diff.ts --before <first capture> --after <corrected capture> --before-sha <first head> --after-sha <corrected head> --out <narrow comparison>
bun scripts/chef/design-capture-diff.ts crop --before <first capture> --after <corrected capture> --before-sha <first head> --after-sha <corrected head> --out <narrow comparison> --report <narrow comparison>/diff-report.json
bun scripts/chef/design-rounds.ts dispatch --branch <branch> --diff <narrow comparison> --head <corrected head>
```

Run broad capture comparisons off-host. The dispatcher requires the narrow comparison's `beforeSha` to match the first reviewed head. Send the narrow manifest and named images, including any screens the correction brought back to their appearance on `main`.

## The two data sets

- Showcase (`fixtures/sample-world-seed.ts`) is the boards' sample world (`tmp/design-review/decisions.md`) at Monday, Nov 2, 10:45 AM: six built-in agents, five chats (two waiting on you, one ended by a restart), Tool runner's four versions and memories, three workflow files (Order refund can't load), four schedules, the twenty runs those and three goals left, five hooks, the GitHub tool source, the plugins' states, a firing storage alert, and the audit entries those leave. Judge layout, hierarchy and density from it. No word in its workflow files is longer than 40 characters, by a test.
- Stress (`responsive.spec.ts`) is pathological on purpose: 300-character unbroken words, a 2,000-character storage key, review titles like "Refund wwww…". Judge overflow and truncation from it, and nothing else.

The same showcase content loads into a running development host with `bun run dev -- --showcase` (below).

## What it captures

| Source | Pages | States | Widths |
| --- | --- | --- | --- |
| `tests/e2e/00-showcase.spec.ts` | every route in `src/application/routes.ts` except redirects, plus named variants (a chat with a waiting approval, a failed run, an attachment; an agent's tabs; a run that failed, was cancelled, is running; a review open; a paused schedule; a failed hook) | ready with believable content | 375, 768, 1280 |
| `tests/e2e/shell-chrome.spec.ts` | the shell on its own: the 190px sidebar, the collapsed rail with its tooltip, the rail's overlay, the phone and touch-tablet drawer, a back button, 320 pixels and 200% text | each named state | 375 to 1280, and 320 |
| `tests/e2e/shell-search.spec.ts` | the search palette: with nothing typed, for "refund", and as a phone's bottom sheet | each named state | 375 and 1280 |
| `tests/e2e/responsive.spec.ts` | every route in `src/application/routes.ts` except redirects, plus named variants (pickers open, a review open, a tab chosen) | ready with the stress data, then each tab the page offers | 375, 768, 1280 |
| `tests/e2e/15-view-states.spec.ts` | each view's index route (`PATHS` in the spec) | loading, empty (when the view can be empty), error, forbidden, ready | 375, 1280 |
| the same | `/health` | refused reads, locked reads, waiting on the engine | 375, 1280 |
| the same | an unknown address | not found | 375, 1280 |

The table samples the main sources. The full list is `SHOWCASE_SPECIFICATIONS` in `scripts/design-review-capture.ts` (exported as `SHOWCASE_SPECIFICATION_PATHS`), which the showcase data set runs and the stress data set skips in favor of `responsive.spec.ts`. It also holds the settings, schedules, health, hooks, chat and run state specifications by group, `fault-remediation.spec.ts` and `confirm-dialog-states.spec.ts`, and the sandboxed-frame panel specifications `tests/panels/{schedule-editor,run-comparison,failure-explanation,run-timeline}-states.spec.ts`, which no page capture sees. Select those with `--grep confirm-dialog-states`, `schedule-editor-states`, `run-comparison-states` and `failure-explanation-states`.

Each manifest line carries `route`, `state`, `tab`, `width`, `height`, `colorScheme`, `address`, `source`, `viewport` (the above-the-fold image), `full` (the whole outlet, present only when the page scrolls) and `geometry` (what the page measured; `geometryError` instead when the probe threw).

## The geometry audit

After each screenshot the capture measures the page (`testing/testing/src/design-review-geometry-probe.ts`) and writes the facts to `geometry/<slug>.json`: each control's box and the box of the label and icons inside it, the sizes and line heights text is set in, each border's width and its contrast against the surface outside it, the left edges text starts on, the gaps between stacked siblings and the edges they start and end on, wide rows whose content starts far from their leading edge, the area of each control that takes a tap, what covers a control or lies on a line of text, boxes with more room above their content than below, and how much of the viewport stays fixed around the scrolling region. When the run ends, `scripts/design-review-geometry.ts` holds those facts to `GEOMETRY_THRESHOLDS` and writes two files beside the manifest:

- `geometry-report.md`: one section per rule that was broken, one line per defect, with what was measured, how many captures show it, at which widths and routes, and up to five screenshots. One defect on forty captures is one line.
- `geometry-findings.json`: the same lines as data, with the thresholds they were held to.

After the rules, the report ends with a "Pattern inventory": labelled buttons grouped across the showcase captures by the job their label asks for, listing each job asked with more than one label or drawn in more than two forms (name, variant, painted height, boxed or bare) under one pointer. It covers buttons only; notices and disclosures are still inventoried by eye.

A control's size and padding are measured on its painted face. A border that draws nothing over a fill clipped inside it is layout room, reported as the control's layout box and held to `hit-takes-space`.

The hit area is measured twice. `hit` is the box the styles claim: the control, a pseudo-element that extends it, a label around it. `unreached` is what the browser answers: on a touch capture the probe asks `elementFromPoint` 21.5 pixels left, right, above and below each control's center, and lists the sides where something else takes the tap (`hit-unreached`). A point that reaches a neighboring control outside this control's own box is the neighbor's tap and passes; a point scrolled out of a scrolling region, or under a fixed or stuck surface, is not asked; a control whose own box is 44 pixels or more is asked 1 pixel inside its edge, because Chromium answers the neighbor within about three quarters of a pixel of a shared edge. Only controls in the viewport of the capture are asked, so a control below the fold is `null`, not passed.

`summary.json` carries the counts under `geometry`. To hold an existing capture to changed thresholds without capturing again, run `bun scripts/design-review-geometry.ts --capture <capture directory>` (exit 1 when the directory holds no measured capture).

The stress captures are measured too, but the rules that read content (`button-wordy`, `leading-space`) skip them. The left-edge rule counts blocks of text, not controls or icons, and the leading-side rule looks only at rows at least 60% of the outlet's width and at most 240 pixels tall.

## Adding a measurement

A measurement that cannot fail is worse than none, because its silence reads as a pass. These rules come from a fix run whose new guards all passed on a gallery that still had the defects:

- **Reproduce the real mechanism**: a guard is accepted only with a positive control that fails it the way the product fails (`display: none`, `text-overflow: ellipsis`, two children in one grid cell), built from the component itself or its real class names, plus a negative control beside it. A fixture of absolutely positioned boxes that restates the guard's own assumption proves only that the guard agrees with itself.
- **One general check, with an allowlist**: "text clipped that may not clip" and "two painted text boxes intersect on both axes" run on every captured state. Never add a guard for one case number; if a state clips or overlaps on purpose, name it in an allowlist with the reason.
- **One rectangle shape**: every helper returns and takes `Box` (`x`, `y`, `width`, `height`), which is also what Playwright's `boundingBox()` returns. Reading `left`, `right`, `top` or `bottom` from one compares against `undefined` and passes every time. Overlap means intersecting on both axes.
- **Assert through the component's contract**: a capture step waits on a role, a data attribute or a count rule, never on product copy or a number that depends on the viewport. A fixture that hard-coded "11 more" failed after a copy change on `main` and read as a regression.
- **Measure the ink, and name the box**: a guard says which box it measures (the border box, the content box, the text's own line box, the glyph) and measures the one a person sees. A guard on a container's border box passes while the text inside it sits visibly off its neighbour's edge.
- **An alignment row gets a measured assertion**: a row that says two things share an edge is held by a browser assertion on that edge (the two rectangles' `x` within a pixel), never only by a test that pins a string in the stylesheet. A pin is rewritten along with the rule it pins, and then nothing holds the row.
- **Poll a value the page refreshes itself**: a count or status the page refreshes on its own schedule is read with `expect.poll` or a locator assertion that retries, never once. A single read passes alone and fails in a full run, when the refresh lands late.
- **A scroll a person makes is real input**: a step that stands for a person scrolling uses a wheel event (`page.mouse.wheel`), never `scrollTo` or `scrollTop`. A product that follows new content releases its own scroll only on wheel, touch, pointer or key input, so after a programmatic scroll it scrolls again a few milliseconds later and the screenshot, the measurement and the next step each see a different page. Setting `scrollTop` is fine for placing a static fixture that runs no product code.
- **Run a failing guard three times before theorizing**: the same message three times is a defect in the page or the guard; three different messages is a race in the harness. Fix the race first, because it hides the defects behind it.
- **Every rule has facts that break it**: the last test in `scripts/design-review-geometry.test.ts` fails when a rule in `GEOMETRY_RULES` has no set of facts in that file that fires it. See a new rule fail on a real captured page before trusting it on the rest.

## Known gaps

Tell the reviewer about these, and do not let a sweep claim coverage it lacks:

- The stress data is pathological on purpose, so it says nothing about hierarchy or density. Use `--data showcase` for those.
- The showcase content is what the seed creates, nothing more. The e2e host has no connected tool sources or live workers of its own beyond the suite's fixtures, and the model provider is a stub that gives every model call one fixed reply, so a chat with a file agent shows the same sentence each turn.
- Item routes (`/agents/:agent`, `/runs/:run`, …) are captured ready only. Their loading, error and not-found states are not.
- Transient states (a toast, a dialog mid-confirmation, streaming chat output, an offline banner) are not in the sweep. Capture them by hand for an implementation review that changes them: `tests/e2e/states-offline.spec.ts` and the chat specifications show how to reach them, and Chrome on `bun run dev` (port 7234) works for a quick look.
- A capture at 480 pixels or narrower turns on Chromium's touch emulation while it screenshots and measures, so styles under `@media (pointer: coarse)` (touch-sized rows, extended hit areas) apply, and turns it off before the specification's own assertions run. Each such capture is repeated at 320 by 640 as its own manifest line, so a phone route has a 375 line and a 320 line; no specification asserts anything at 320. Wider captures keep a mouse pointer, so a touch tablet is not covered. The geometry report says so if no capture emulated a coarse pointer.
- The probe's own browser specification (`tests/e2e/design-review-geometry-probe.spec.ts`) measures hand-written static pages, not Cinder components, so it does not meet "Reproduce the real mechanism" above. The hit-area, padding, covered-control and fixed-chrome rules have also fired on real chat pages; `icon-pitch` and the scroll-fade kind of `occluded` have fired only on the static page.
- A component gallery captured full-bleed, with no application shell around it, cannot show transcript width, page gutters or how far an action sits from the content at desktop width. Rows about those are judged on the consuming page's capture (Interborough's chat routes for Cinder Chat): route them there when the rows are written, or the reviewer can only answer `unverified`.
- Hover and focus states are not captured. Focus rings matter to the owner, so a change to them is shown with hand-taken captures.

## Focused fixture comparisons

Use `visual-diff.yml` for changes under `components/*/src`. Select the affected fixture component slugs from the evidence plan for the exact candidate. Keep the selection focused for shared paths and record the named fixture witnesses. The workflow uses the same component selection on the candidate and its merge base with `main`.

```sh
gh workflow run visual-diff.yml --ref <branch> -f ref=<sha> -f components=<affected-slugs>
gh run download <run id> -n visual-diff-<run id> -D <fixture comparison directory>
```

Give the reviewer the fixture artifact's `diff-report.json` alongside `review-input.json` and the changed fixture images. Use the three crops for changed images, the available whole image for additions and removals, and both whole images for resizes. The report identifies the head, base, changed paths, fixture selection and both render receipts. Both render receipts identify the Chromium setting used to run Skia's baseline rendering path. For each shared path that needs a witness, and each other changed component path the fixture review witnesses instead of a capture, record its selected fixture slugs under `fixtureWitnesses` and bind the independent review to the exact report with `fixtureReportDigest`.

Pass the report to `design-verdict.ts record` with `--fixture-diff` and its screen verdicts with `--fixture-screens`. An unchanged report uses an empty fixture verdicts file. Follow the example in the [test lanes guide](../../../../documentation/repository/test-lanes-and-checks.md#focused-fixture-comparisons) alongside the Interborough record. Complete the separate independent release review before landing.

## A one-page look

For a quick check while iterating, start `bun run dev -- --showcase` and use Chrome to inspect the page at 375 and 1280 pixels. The showcase host keeps its state in `tmp/interborough-showcase` in the repository (or in `INTERBOROUGH_SHOWCASE_HOME`, when that is set; it ignores `INTERBOROUGH_HOME`), never in the real `~/.interborough`. It turns the demo plugin on, so the scripted agents (`demo:assistant`, `demo:tool-runner`, `demo:request-human-input`) answer chats, and it connects a stub model provider with two models, so the model picker has a choice; no real provider key is used. Once it listens, it fills itself with the showcase content and prints one line saying what it created; a second start against the same home creates nothing. Delete `tmp/interborough-showcase` to start over. It is still not a substitute for the capture before an implementation review, because a host you have clicked around in holds whatever state you left behind.

A plain `bun run dev` holds the real home's data, or none.
