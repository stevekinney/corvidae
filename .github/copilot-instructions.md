# Review guidance

This is a public, pre-1.0 Bun and Turborepo workspace. The full policy is the "Review guidelines" section of `AGENTS.md`.

Use the stable candidate named for review. Read existing findings before posting. When another reviewer owns the primary pass, focus on uncovered changed behavior and any independent review the pull request requires. For a concrete finding, check the linked COR issue and search Linear for the affected behavior. Cite matching scope and decisions. If Linear is unavailable, disclose that only for findings where it matters.

Breaking changes are acceptable during pre-release. Do not request compatibility wrappers, deprecation periods, or retention of obsolete APIs to preserve prior behavior. Update affected in-repository callers directly and remove deprecated code in the replaced path. Continue checking persisted data, wire protocols, and published contracts for concrete defects.

Comment only when you can state a concrete failure: the inputs or interleaving, a supported configuration, and the wrong durable result. Flag:

- Correctness or data loss, including state written or exposed before its durable commit, or a post-commit failure swallowed with no repair.
- Check-then-act without a fence on the state it read; cleanup or settlement bound to a stale generation or round.
- A retry or replay that performs a different operation than its receipt records.
- Missing authorization on a new route or lookup; unvalidated input at an exported boundary.
- Fields or parts dropped across an adapter, projection, or wire mapping.
- One-way doors: persisted formats or schemas, wire protocols, published exports or specs.

Block only on demonstrated correctness risks and their concrete consequences. Touching a one-way door or making a deliberate breaking change is not itself a blocker. Omit nitpicks and optional refactoring suggestions.

Never comment on:

- Lines this pull request did not change, or behavior already on `main`.
- Anything `bun run lint`, `bun run format:check`, or the type checker enforces, including the ban on synchronous `.resolves`/`.rejects`.
- Scenarios that need an unsupported configuration, a hostile in-process caller, or an interleaving that a lease or claim already fences out.
- Behavior a linked COR issue or decision document specifies; cite it and stop.
- Syntax or compilation speculation about changed lines when the pull request cites a run that compiled and exercised them.
- Style, naming, documentation wording, speculative hardening, compatibility shims, or missing Git hooks (the repository intentionally installs none).

On a re-review, compare the last reviewed head with the current head. Examine changed lines and any contract affected by the correction. Reuse earlier coverage and dispositions while their evidence still applies. Report each new material defect once, with all affected locations in the same thread. Keep the existing limit of six findings per review.
