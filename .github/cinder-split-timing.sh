#!/usr/bin/env bash
set -euo pipefail
label=$1
sha=$2
component=$3
lane=$4
directory="$HOME/cinder-split-$label-$lane"
mkdir -p "$directory"
git clone --quiet --filter=blob:none --no-checkout https://github.com/stevekinney/corvidae.git "$directory/repo"
cd "$directory/repo"
git checkout --quiet --detach "$sha"
git update-ref refs/remotes/origin/main "$sha"
bun_version=$(jq -r '.packageManager | sub("^bun@";"")' package.json)
if [ "$(bun --version)" != "$bun_version" ]; then
  BUN_INSTALL="$directory/toolchain" bash -s "bun-v$bun_version" < <(curl -fsSL https://bun.sh/install)
  export PATH="$directory/toolchain/bin:$PATH"
fi
export PATH="$(dirname "$(bun -e 'console.log(process.execPath)')"):$(dirname "$(node -p process.execPath)"):$(ls -d /usr/lib/postgresql/*/bin | tail -1):$PATH"
export CI=true TURBO_CACHE=local:rw TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
unset TURBO_TOKEN TURBO_TEAM
printf 'revision=%s\n' "$(git rev-parse HEAD)" | tee "$directory/summary"
printf 'bun=%s node=%s cpus=%s kernel=%s\n' "$(bun --version)" "$(node --version)" "$(nproc)" "$(uname -r)" | tee -a "$directory/summary"
bun install --frozen-lockfile >"$directory/install.log" 2>&1
bunx playwright install --with-deps chromium >"$directory/playwright-install.log" 2>&1
capabilities=$(awk '/^CapEff/ {print $2}' /proc/self/status)
[[ "$capabilities" =~ ^0+$ ]]
measure() {
  local name=$1 status=0 start=$SECONDS
  shift
  printf '%s load-before=%s\n' "$name" "$(cut -d' ' -f1 /proc/loadavg)" | tee -a "$directory/summary"
  "$@" >"$directory/$name.log" 2>&1 || status=$?
  printf '%s wall-seconds=%d exit=%d load-after=%s\n' "$name" "$((SECONDS-start))" "$status" "$(cut -d' ' -f1 /proc/loadavg)" | tee -a "$directory/summary"
  if [ "$status" -eq 126 ] || [ "$status" -eq 127 ]; then exit "$status"; fi
}
apply_leaf_edit() {
  sed -i '/^<script lang="ts" module>$/a\  // Cache isolation measurement.' "$component"
}
case "$lane" in
  check|validate)
    export TURBO_CACHE_DIR="$directory/cache-$lane"
    measure "$lane-cold" bun run "$lane"
    apply_leaf_edit
    measure "$lane-incremental" bun run "$lane"
    exit 0
    ;;
  cache) ;;
  *) exit 2 ;;
esac
export TURBO_CACHE_DIR="$directory/cache-dry"
measure cache-warm bunx turbo run lint typecheck test --continue --concurrency=2
bunx turbo run lint typecheck test --dry=json > "$directory/warm-unedited.json"
apply_leaf_edit
git diff -- "$component" > "$directory/edit.diff"
bunx turbo run lint typecheck test --dry=json > "$directory/warm-edited.json"
for kind in unedited edited; do
  jq -r '.tasks[] | select(.command != null and .cache.status=="MISS") | .taskId' "$directory/warm-$kind.json" | LC_ALL=C sort > "$directory/miss-$kind.txt"
done
comm -13 "$directory/miss-unedited.txt" "$directory/miss-edited.txt" > "$directory/edit-new-misses.txt"
printf 'warm-unedited-misses=%s warm-edited-misses=%s edit-new-misses=%s\n' "$(wc -l < "$directory/miss-unedited.txt")" "$(wc -l < "$directory/miss-edited.txt")" "$(wc -l < "$directory/edit-new-misses.txt")" | tee -a "$directory/summary"
