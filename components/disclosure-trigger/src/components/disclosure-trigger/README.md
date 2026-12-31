# DisclosureTrigger

Use for a compact button that opens related details.

## Usage

Give it the region it opens, and it draws a `<details>` whose `<summary>` is the trigger. A page that never hydrates can still open it. `open` is bindable, and every other attribute goes on the `<summary>`. A `<summary>` cannot be disabled and takes no `form`, `name` or `value`.

```svelte
<DisclosureTrigger bind:open>
  Details
  {#snippet region()}
    <p>The next sync is scheduled for 09:00.</p>
  {/snippet}
</DisclosureTrigger>
```

When the trigger names a section, pass `heading={{ level: 3, id, class }}`. The label is drawn as that heading inside the `<summary>`; a heading around the whole component would hold the region too.

## Which to use

- **`region`:** the region can sit directly after the trigger. Choose it unless something below rules it out.
- **`Collapsible`:** the trigger and content are a block of their own, a full-width row with a heading and a panel.
- **The bare button:** the region can't sit beside the trigger, such as a trigger in a heading's actions that opens something further down. It takes `open` and `controls`, you hide the region, and it needs a script: on a page that never hydrates it opens nothing.

```svelte
<DisclosureTrigger {open} controls="schema" onclick={() => (open = !open)}>
  Show the schema
</DisclosureTrigger>
```
