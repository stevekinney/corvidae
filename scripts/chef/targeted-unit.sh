#!/usr/bin/env bash
set -eo pipefail
read -r -a paths <<< "$UNIT_PATHS"
fixture_root=components/examples/browser/fixture-support
curated_root="$fixture_root/fixtures/curated-highlighter"
curated=0
manifest=0
remaining=()
for path in "${paths[@]}"; do
  selected="${path#./}"
  selected="${selected%/}"
  if [ "$selected" = . ]; then selected=; fi
  if [ "$UNIT_WORKSPACE" != . ]; then selected="$UNIT_WORKSPACE${selected:+/$selected}"; fi
  if [[ -z "$selected" || "$selected" = "$fixture_root" || "$selected" = "$fixture_root/"* || "$fixture_root" = "$selected/"* ]]; then
    manifest=1
  fi
  if [[ -z "$selected" || "$selected" = "$curated_root" || "$selected" = "$curated_root/"* || "$curated_root" = "$selected/"* ]]; then
    curated=1
    # The verifier runs every curated artifact case with its build output. A parent directory
    # remains selected for its other tests, with the curated test excluded from Bun below.
    if [[ "$selected" = "$curated_root" || "$selected" = "$curated_root/"* ]]; then continue; fi
  fi
  remaining+=("$path")
done
if [ "${1:-}" = --classify ]; then
  if [ "$curated" = 1 ]; then echo 'curated=true'; else echo 'curated=false'; fi
  exit
fi
# Every lane starts `bun test` through the shared runner, which carries the repository's per-test
# deadline (scripts/test-deadlines.ts). Bun's own five-second default applies to a bare `bun test`.
runner="$PWD/scripts/bun-test.ts"
bun_test() { bun "$runner" "$@"; }
# Record the shared deadline in the job log, so a hosted run shows which one applied.
bun -e 'import { TEST_TIMEOUT_ARGUMENT } from "./scripts/test-deadlines.ts"; console.log(`::notice::targeted unit lane runs bun test ${TEST_TIMEOUT_ARGUMENT} through scripts/bun-test.ts`);'
reporter=(--reporter=junit "--reporter-outfile=$RUNNER_TEMP/ci-replay-junit-raw.xml")

exclude=()
if [ "$curated" = 1 ]; then
  bun components/examples/browser/fixture-support/scripts/verify-curated-build.ts
  paths=("${remaining[@]}")
  if [ "${#paths[@]}" = 0 ]; then exit; fi
  exclude=("--path-ignore-patterns=**/curated-highlighter/artifacts.test.ts")
fi
if [ "$manifest" = 1 ]; then
  bun components/examples/browser/fixture-support/scripts/prepare-manifest.ts
fi
# Bun treats bare paths as substring filters. Resolve each selection from the lane's
# working directory so scripts/ cannot pull in another workspace's scripts/.
for index in "${!paths[@]}"; do
  paths[$index]="./${paths[$index]#./}"
done
if [ "$UNIT_WORKSPACE" = . ]; then
  bun_test "${reporter[@]}" "${exclude[@]}" "${paths[@]}"
  exit
fi
cd "$UNIT_WORKSPACE"
config=()
if [ -z "$UNIT_CONFIG" ] && [ "$UNIT_WORKSPACE" = applications/interborough ]; then
  host=0
  for path in "${paths[@]}"; do
    case "${path#./}" in src/host|src/host/*|fixtures|fixtures/*) host=1 ;; esac
  done
  if [ "$host" = 0 ]; then UNIT_CONFIG=./bunfig.ui.toml; fi
  if [ "$host" = 1 ]; then echo "::notice::host-lane paths run under the default bunfig; dispatch UI tests separately with unit_config=./bunfig.ui.toml"; fi
fi
if [ -n "$UNIT_CONFIG" ]; then config=("--config=$UNIT_CONFIG"); fi
# Playground's custom runner supplies its own browser conditions. The other
# workspaces declare them on the test command. Server packages need the defaults.
if [ "$UNIT_WORKSPACE" = applications/playground ]; then
  bun_test "${reporter[@]}" --isolate "${config[@]}" --conditions browser --conditions svelte "${exclude[@]}" "${paths[@]}"
  exit
fi
conditions=()
if [ "$UNIT_WORKSPACE" != applications/interborough ] || [ -n "$UNIT_CONFIG" ]; then
  test_command=$(bun -e 'console.log((await Bun.file("package.json").json()).scripts?.test ?? "")')
  for condition in browser svelte; do
    if [[ " $test_command " == *" --conditions $condition "* ]]; then
      conditions+=(--conditions "$condition")
    fi
  done
fi
bun_test "${reporter[@]}" "${config[@]}" "${conditions[@]}" "${exclude[@]}" "${paths[@]}"
