# Fixture screenshots

Fixture and Terminal browser tests save screenshot artifacts for review. The repository does not store baseline images. Use a focused comparison against `main` for changed fixtures. The scheduled visual workflow runs the full fixture matrix.

## Capture

Set `CINDER_VISUAL_DIFF=capture` and `CINDER_VISUAL_CAPTURE_DIRECTORY` to save `<directory>/<component>/<theme>-<viewport>-<fixture>.png`. Without a capture directory, the default screenshot helper writes disposable images for manual review.

The hosted renderer archives the requested source revision and builds its pinned Linux ARM64 renderer. It generates the fixture manifest and computes the expected screenshot paths from that revision's fixture and interaction declarations before running Playwright. For older archived revisions, the renderer uses the paths committed with the revision. Each shard uploads its inventory, Playwright report, and images. The merge step checks that the inventories agree and that their combined images cover the requested selection.

## Focused comparison

Run `bun scripts/chef/targeted-run.ts --dry-run --fixture-components <slugs> --json` to see the CI plan. The comparison workflow renders the candidate and the selected `main` revision in the same scope and publishes the changed images, including repeated captures when it checks reproducibility. Inspect the report and the before, after, and diff images. Record the required verdicts against that report.

## Nightly evidence

The normal `main.yml` nightly calls `visual-render.yml` to render the full fixture matrix. Release verification reads its published evidence through `visual-nightly-release.yml`. The browser suites still run fixture and Terminal behavioral checks.

COR-2905 retired `update-snapshots`, `baselines-from-run`, and the `baseline-refresh` workflow.
