# Fixture screenshots

Fixture and Terminal browser tests save screenshots for manual review. They no
longer compare against committed images during ordinary CI. A focused comparison
against `main` is the visual evidence for a UI change; the full fixture matrix
runs nightly.

## Capture mode

Set `CINDER_VISUAL_DIFF=capture` with `CINDER_VISUAL_CAPTURE_DIRECTORY` to
write `<directory>/<component>/<theme>-<viewport>-<fixture>.png`. Capture mode
does not read or compare a committed image. With no mode set, the helper writes
the same screenshots under `screenshots/<component>/` for manual review.

`CINDER_TEST_COMPONENTS` still scopes fixture capture and targeted checks. It
accepts a comma-separated component list and preserves the behavioural
assertions for the selected components.

## Focused comparisons

Use `bun scripts/chef/targeted-run.ts --dry-run --fixture-components <slugs>
--json` to inspect the CI plan for a changed component. The coordinator
dispatches the approved plan; do not run the browser suite on a development
host. The comparison workflow renders the candidate and its `main` base,
publishes the changed images, and requires a screen verdict for each change.

## Retired baseline tools

The historical Linux images and refresh commands remain temporarily for
COR-2905, which removes them. They are not a normal-CI gate and should not be
used as a substitute for the focused comparison evidence above.
