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
admitted="$(bun -e '
import { readFileSync } from "node:fs";
import { laneAdmits } from "./scripts/chef/focused-checks.ts";
const [workspace, path] = process.argv.slice(1);
const root = workspace === ".";
const manifest = root ? "package.json" : `${workspace}/package.json`;
const file = root ? path : path;
const command = root ? "test:self:slow" : "test:slow";
console.log(laneAdmits(readFileSync(manifest, "utf8"), file, root ? "." : workspace, command) === true ? "yes" : "no");
' "$workspace" "${paths[0]}")"
if [ "$admitted" != yes ]; then
  echo "::error::The owning isolated command does not admit ${paths[0]}."
  exit 1
fi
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
