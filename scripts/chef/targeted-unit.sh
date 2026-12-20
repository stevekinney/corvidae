#!/usr/bin/env bash
set -eo pipefail
read -r -a paths <<< "$UNIT_PATHS"
# Every lane starts `bun test` through the shared runner, which carries the repository's per-test
# deadline (scripts/test-deadlines.ts). Bun's own five-second default applies to a bare `bun test`.
runner="$PWD/scripts/bun-test.ts"
bun_test() { bun "$runner" "$@"; }
# Record the shared deadline in the job log, so a hosted run shows which one applied.
bun -e 'import { TEST_TIMEOUT_ARGUMENT } from "./scripts/test-deadlines.ts"; console.log(`::notice::targeted unit lane runs bun test ${TEST_TIMEOUT_ARGUMENT} through scripts/bun-test.ts`);'
reporter=(--reporter=junit "--reporter-outfile=$RUNNER_TEMP/ci-replay-junit-raw.xml")

needs_fixture_manifest() {
  local path="${1#./}"
  path="${path%/}"
  case "$UNIT_WORKSPACE:$path" in
    .:|.:.|.:components|.:components/examples|.:components/examples/browser|.:components/examples/browser/fixture-support|.:components/examples/browser/fixture-support/*|components/examples:|components/examples:.|components/examples:browser|components/examples:browser/fixture-support|components/examples:browser/fixture-support/*) return 0 ;;
  esac
  return 1
}

if [ "$UNIT_WORKSPACE" = . ]; then
  for path in "${paths[@]}"; do
    if needs_fixture_manifest "$path"; then
      bun components/examples/browser/fixture-support/scripts/prepare-manifest.ts
      break
    fi
  done
  bun_test "${reporter[@]}" "${paths[@]}"
  exit
fi
if [ "$UNIT_WORKSPACE" = components/examples ]; then
  remaining=()
  curated=0
  for path in "${paths[@]}"; do
    case "${path#./}" in
      browser/fixture-support/fixtures/curated-highlighter|browser/fixture-support/fixtures/curated-highlighter/*) curated=1 ;;
      *) remaining+=("$path") ;;
    esac
  done
  if [ "$curated" = 1 ]; then
    bun components/examples/browser/fixture-support/scripts/verify-curated-build.ts
    paths=("${remaining[@]}")
    if [ "${#paths[@]}" = 0 ]; then exit; fi
  fi
  for path in "${paths[@]}"; do
    if needs_fixture_manifest "$path"; then
      bun components/examples/browser/fixture-support/scripts/prepare-manifest.ts
      break
    fi
  done
fi
cd "$UNIT_WORKSPACE"
config=()
if [ -z "$UNIT_CONFIG" ] && [ "$UNIT_WORKSPACE" = applications/interborough ]; then
  host=0
  for path in "${paths[@]}"; do
    case "$path" in src/host|src/host/*|fixtures|fixtures/*) host=1 ;; esac
  done
  if [ "$host" = 0 ]; then UNIT_CONFIG=./bunfig.ui.toml; fi
  if [ "$host" = 1 ]; then echo "::notice::host-lane paths run under the default bunfig; dispatch UI tests separately with unit_config=./bunfig.ui.toml"; fi
fi
if [ -n "$UNIT_CONFIG" ]; then config=("--config=$UNIT_CONFIG"); fi
conditions=(--conditions browser --conditions svelte)
if [ -z "$UNIT_CONFIG" ] && [ "$UNIT_WORKSPACE" = applications/interborough ]; then
  conditions=()
fi
# Bureau SDK's own `test` script runs without the browser condition, under which prettier resolves
# to its standalone build and scripts/generate.test.ts cannot load.
if [ "$UNIT_WORKSPACE" = packages/bureau-sdk ]; then
  conditions=()
fi
if [ "$UNIT_WORKSPACE" = applications/playground ]; then
  bun_test "${reporter[@]}" --isolate "${config[@]}" "${conditions[@]}" "${paths[@]}"
  exit
fi
bun_test "${reporter[@]}" "${config[@]}" "${conditions[@]}" "${paths[@]}"
