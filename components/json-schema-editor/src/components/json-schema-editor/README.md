# JsonSchemaEditor

Multi-view editor for authoring JSON Schema documents with form, raw JSON, and diff modes plus undo history and validation.

## Usage

```svelte
<script lang="ts">
  import { JsonSchemaEditor } from '@lostgradient/cinder';
  import type { JsonSchemaValue } from '@lostgradient/cinder';

  let schema = $state<JsonSchemaValue | string>({ type: 'string' });
</script>

<JsonSchemaEditor
  id="schema-editor"
  {schema}
  onValueChangeRequest={({ schema: nextSchema }) => (schema = nextSchema)}
/>
```

## State ownership

Pass `schema` with `onValueChangeRequest` when the parent owns the current schema. Every committed edit asks the parent to update its value, and a later `schema` value from the parent becomes authoritative. The handler may return the accepted or replacement schema, including through a promise, to settle a request without changing the prop—for example, when rejecting it with the same current schema. While a request is pending, a later commit is restored to the authoritative parent schema instead of creating a second request. Use the optional `onSchemaChange` callback to observe changes the parent accepts. Supplying `schema` without `onValueChangeRequest` preserves the previous locally managed behavior: it is an initial value, not a controlled contract.

```svelte
<JsonSchemaEditor
  id="controlled-schema-editor"
  {schema}
  onValueChangeRequest={({ schema: nextSchema }) => (schema = nextSchema)}
/>
```

Pass `defaultSchema` when the editor should own changes after initialization. Omitting both starts with an empty JSON Schema. Do not pass `schema` and `defaultSchema` together.

```svelte
<JsonSchemaEditor id="local-schema-editor" defaultSchema={{ type: 'object', properties: {} }} />
```

## Read-only schemas

Pass `readonly` to show the schema's fields without editor controls or validation. The projection follows local references and preserves nested fields and conditional branches. `layout="rows"` presents unframed rows; the default is a table. `raw` selects a collapsed disclosure, an open document beside the fields, or no raw document with `"collapsed"`, `"beside"`, or `"none"`. Set `label`, `rawLabel`, `emptyLabel`, `caption`, and `maxDepth` to suit the context.

```svelte
<JsonSchemaEditor readonly {schema} label="Workflow input" layout="rows" raw="none" />
```

## Guidance

### Use When

- Letting users edit a JSON Schema with a guided form alongside the raw source.
- Reviewing schema changes against a baseline via the built-in diff view.

### Avoid When

- Editing arbitrary free-form JSON with no schema semantics — use a plain code editor instead.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `caption` | `string` | no | — | Optional note below the read-only fields. |
| `class` | `string` | no | — | Additional class merged onto the `.cinder-jse` root element. |
| `draftOverride` | `"2020-12"` \| `"2019-09"` \| `"draft-07"` | no | — | Force a draft override regardless of $schema. |
| `emptyLabel` | `string` | no | — | Label shown when the read-only schema has no fields. |
| `id` | `string` | no | — | Required for editing and optional for the read-only projection. |
| `label` | `string` | no | — | Accessible name for the editor region and its view controls. |
| `layout` | `"table"` \| `"rows"` | no | — | Present read-only fields as a table or unframed rows. |
| `maxDepth` | `number` | no | — | Maximum number of nested levels projected in read-only mode. |
| `maxHistory` | `number` | no | — | Maximum history entries (default 100). |
| `raw` | `"collapsed"` \| `"beside"` \| `"none"` | no | — | Placement of the raw document in read-only mode. |
| `rawLabel` | `string` | no | — | Label for the raw schema document in read-only mode. |
| `readonly` | `boolean` | no | — | Read-only mode disables all mutations. |
| `schema` | `unknown` | no | — | Schema to edit or display. Read-only mode also accepts absent and non-object values. |
| `schemaKey` | `string` | no | — | Changing this triggers a full reset (history clears). |
| `variant` | `"document"` \| `"fields"` \| `"fields-with-json"` | no | `"document"` | `document` (the default) is the whole editor: its validity toolbar, the Form, JSON and Diff views, and the schema's title, description and type. `fields` is the fields table alone, for an object schema whose page already says what it is: Field, Type, Description and Required, each row's actions, and "Add a field", with no document chrome around it. `fields-with-json` adds Form and JSON schema tabs to that table. |
| `view` | `"form"` \| `"json"` \| `"diff"` | no | — | Active view: form / json / diff. Bindable. |
| `defaultSchema` | `(opaque)` | no | — | Initial schema for an uncontrolled editor. Not expressible in JSON Schema; see the component types for the signature. |
| `onRevert` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onSchemaChange` | `(opaque)` | no | — | Observe an accepted schema change. Not expressible in JSON Schema; see the component types for the signature. |
| `onValidate` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onValueChangeRequest` | `(opaque)` | no | — | With `schema`, activates controlled state and requests each committed parent update. Not expressible in JSON Schema; see the component types for the signature. |
| `original` | `(opaque)` | no | — | Optional explicit baseline; defaults to the initial schema input. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
