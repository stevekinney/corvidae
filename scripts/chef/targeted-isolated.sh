#!/usr/bin/env bash
set -eo pipefail
read -r -a paths <<< "$ISOLATED_PATHS"
if [ "${#paths[@]}" -ne 1 ]; then
  echo "::error::An isolated lane must name exactly one test file."
  exit 2
fi

# The selection manifest narrows the owning script without replacing it. The package setup,
# conditions and roots remain those of `test:slow`; the root uses `test:self:slow`.
workspace="$ISOLATED_WORKSPACE"
digest="$(bun -e '
import { writeManifest } from "./scripts/affected-tests-manifest.ts";
const [workspace, path] = process.argv.slice(1);
console.log(writeManifest({version: 1, workspaces: {[workspace]: {mode: "partial", files: [path]}}}));
' "$workspace" "${paths[0]}")"
export CORVIDAE_TEST_SELECTION="$digest"
if [ "$workspace" = . ]; then
  bun run test:self:slow
else
  (cd "$workspace" && bun run test:slow)
fi
