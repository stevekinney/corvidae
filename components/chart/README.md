# @lostgradient/chart

The Cinder `chart` family: `area-chart`, `bar-chart`, `donut-chart`, `dot-plot`, `gantt-chart`, `line-chart`, `matrix-chart`, `sparkbar`, `spectrogram`, `spectrum-chart`, `waveform`. `@lostgradient/cinder` depends on this private workspace and re-exports its components; a release of Cinder vendors these sources into its own `src`, so the published paths are unchanged. `packages/component-tooling/scripts/extract-families.ts` wrote it from `packages/component-tooling/families.json`.

## Commands

```bash
bun run lint
bun run typecheck
bun run test
```
