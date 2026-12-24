# DataList — Accessibility Notes

## Semantic structure

DataList renders a `<ul role="list">`. The `role="list"` attribute is stated explicitly because browsers that apply `list-style: none` (for example via a CSS reset) may strip the implicit list role in Safari/VoiceOver, causing the element to be announced as a group instead of a list.

```html
<ul role="list" class="cinder-data-list">
  <!-- each row rendered by children(entry) must be an <li> -->
  <li class="cinder-stacked-list-item">...</li>
</ul>
```

## Child contract

Every element produced by the `children` snippet must be a valid `<li>` so the `<ul>` has a valid DOM structure. [`StackedListItem`](../stacked-list-item/README.md) is the recommended row: it renders an `<li>` with leading/title/description/ meta/trailing slots. Do not render `<div>`, `<span>`, or arbitrary fragments directly inside DataList — doing so creates invalid HTML.

## Day groups

With `groupBy` each group is an `<li>` that holds a header (`<div id>`) and a nested `<ul role="list" aria-labelledby>` named by that header, so a screen reader announces "Today, Monday, Nov 2, list, 3 items" rather than a flat run of rows. The header is a plain element, not a heading: it names a list, and a page that wants its days in the heading outline should say so itself.

## Live insertion

With `insertionAnnouncement` the list holds one extra native `<li>` that contains a polite live region (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`). Until rows arrive the element is not drawn and takes no space; once it announces it is drawn as an accent status strip above the first group, with the same text. It speaks the text you return when rows that were not in the previous render appear (`1 new run`); the first render and removed or reordered rows are not announced. Do not also announce the same change elsewhere on the page.

## Accessible naming

DataList does not supply an accessible name for the list. Consumers are responsible for labelling the list through one of:

- An immediately-preceding heading (the most common approach; screen readers associate the preceding heading in the reading order):
  ```svelte
  <h2 id="team-heading">Team members</h2>
  <DataList aria-labelledby="team-heading" items={members}>
  ```
- An `aria-label` passed directly. DataList extends `HTMLAttributes<HTMLUListElement>` and forwards unrecognized props onto the `<ul>`, so standard list attributes (`aria-label`, `aria-labelledby`, `id`, `data-*`) pass straight through:
  ```svelte
  <DataList aria-label="Team members" items={members}>
  ```

Without a visible or programmatic label, screen reader users navigating by list shortcuts land on an unnamed list.

## Empty state

When `items` is empty and an `empty` snippet is provided, the empty content is wrapped in a single `<li class="cinder-data-list-empty">`. This keeps the `<ul>` structurally valid (a list with one item announces normally) and means screen readers read the empty state as a list item — for example: "list, 1 item, No team members yet, end of list."

## Keyboard and focus

DataList is a static, non-interactive list container. It applies no `role` or keyboard handling of its own, and each row's interactive controls (for example, an anchor in StackedListItem or a button in a trailing slot) are what a person tabs to.

It does keep focus inside itself while its rows change. A row that holds focus, or a control in it, keeps focus when the list moves it, which a browser would otherwise drop. A row that stays while its focused control goes takes focus. When the focused row is taken out, the list takes it, so the next Tab goes on from the list rather than from the top of the page. The row or the list is focusable only until focus leaves it, and focus that a person has moved elsewhere is never taken back. A list that is replaced altogether, for an empty or loading state, has nothing left to hold focus.

## Row dividers

DataList does not draw row dividers. Dividers are owned by the row primitive (`StackedListItem` uses `border-bottom`). Do not add a top or bottom border to DataList rows outside the row component — that would double the separator.

## Composing with StackedListItem

See [`stacked-list-item.a11y.md`](../stacked-list-item/stacked-list-item.a11y.md) for the row-level accessibility contract, including title-region roles, trailing-control naming, and the link/href pattern.
