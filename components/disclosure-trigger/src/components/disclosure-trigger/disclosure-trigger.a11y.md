# Accessibility

With a `region`, the trigger is the `<summary>` of a native `<details>`: the browser reports open or closed itself, it opens with no script, and it carries no `aria-expanded`, `aria-controls` or button role. Without a `region`, the trigger is a button that exposes `aria-expanded` and, when supplied, `aria-controls` for its related region.
