# Faq

<!-- generated:a11y-record:required -->

`Faq` presents a page's frequently asked questions and answers, folded into an accordion or printed as a list.

## Usage

```svelte
<script lang="ts">
  import { Faq } from '@lostgradient/cinder';

  const items = [
    {
      id: 'trial',
      question: 'Is there a free trial?',
      answer: 'Yes. Every plan starts with 14 days free.',
    },
    {
      id: 'cancel',
      question: 'Can I cancel at any time?',
      answer: 'Yes, from your account settings.',
    },
  ];
</script>

<Faq {items} />
```

The default `presentation` is an `accordion`, built from Cinder's `Accordion` and `AccordionItem`, so it keeps their keyboard behaviour and disclosure semantics. Only one answer is open at a time; set `multiple` to let several stay open. Every question is a heading at `headingLevel` (default 3, typed 2 to 6), inside the trigger button.

`presentation="list"` prints every question and answer. Each item is a list item holding a heading and a paragraph, so the questions stay in the page's heading outline. `columns` (1, 2 or 3) fills that many columns once the FAQ is wide enough, by its own width and not the viewport's. `layout="side-by-side"` sets each question beside its answer, one row per item with a rule between rows, and stacks them when narrow; it is always one column, so it ignores `columns`. `columns` and `layout` do nothing in an accordion.

The FAQ has no title of its own: wrap it in a `Section` (display size, with an eyebrow such as "FAQ") and set `headingLevel` one deeper than the Section's. Answers are plain text; for rich answers, compose `Accordion` directly.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-faq`. |
| `columns` | `1` \| `2` \| `3` | no | `1` | How many columns a `list` fills once the FAQ is wide enough. An `accordion` and a `side-by-side` list are always one column. |
| `layout` | `"stacked"` \| `"side-by-side"` | no | `"stacked"` | `side-by-side` sets each question beside its answer, one row per item with a rule between rows, and stacks them when the FAQ is narrow. Only a `list` has it. |
| `multiple` | `boolean` | no | `false` | Whether an `accordion` lets more than one answer be open at once. A `list` ignores it. |
| `presentation` | `"accordion"` \| `"list"` | no | `"accordion"` | `accordion` folds each answer into a disclosure panel; `list` prints every question and answer. |
| `headingLevel` | `(opaque)` | no | — | The heading level of each question. Pick the level under the FAQ's own title. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | The questions and answers, in reading order. Each `id` must be unique; a repeat is dropped. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
