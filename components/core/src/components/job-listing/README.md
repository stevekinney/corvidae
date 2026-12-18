# JobListing

<!-- generated:a11y-record:required -->

`JobListing` lists open positions. Each is a link with its department, a short description, its location and its kind of employment.

## Usage

```svelte
<script lang="ts">
  import { JobListing } from '@lostgradient/cinder';

  const items = [
    {
      id: 'designer',
      title: 'Product designer',
      href: '/careers/designer',
      department: 'Design',
      location: 'Remote, Europe',
      employmentType: 'Full time',
    },
  ];
</script>

<JobListing {items} />
```

Each position is an item of a list, with its title as a heading at `headingLevel` (default 3, typed 2 to 6) and the link inside the heading. The link is the only tab stop, and its hit area covers the whole row. The department is a badge beside the title; the location and employment type are a row of text with decorative icons. A position with neither has no row.

`groupBy="department"` draws a heading for each department, in the order they first appear, with its positions beneath. The department headings take `headingLevel` and the titles one level deeper, to a limit of `h6`, so at `headingLevel={6}` both are `h6`. A position with no department goes in a final group headed "Other". The badge is left out when grouped, since the heading says it.

With no positions the list shows `emptyMessage` (default "No open positions right now.") and no list. To filter, keep the state in the page and pass the filtered `items`, as the filter example does with a `SegmentedControl`. A repeated `id` is dropped.

Put the list under a display `Section` and set `headingLevel` one deeper than the Section's.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-job-listing`. |
| `emptyMessage` | `string` | no | `"No open positions right now."` | What is shown when there are no positions. |
| `groupBy` | `"none"` \| `"department"` | no | `"none"` | `department` draws a heading for each department, in the order they first appear, with its positions beneath. A position with no department goes in a final "Other" group. |
| `header` | `(opaque)` | no | — | Content above the positions, such as a Section heading or a filter. It is inset by the rows' own padding, so it starts on the same edge as the position titles and group headings. Not expressible in JSON Schema; see the component types for the signature. |
| `headingLevel` | `(opaque)` | no | — | The heading level of each position's title. When grouped, it is the level of each department heading and the titles sit one level deeper, to `h6`. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | The open positions, in reading order. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
