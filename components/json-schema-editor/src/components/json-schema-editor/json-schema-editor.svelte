<script lang="ts" module>
  export type {
    JsonSchemaDraft,
    JsonSchemaEditorChangeEvent,
    JsonSchemaEditorMode,
    JsonSchemaEditorProps,
    JsonSchemaEditorRevertEvent,
    JsonSchemaEditorView,
    JsonSchemaKnownDraft,
    JsonSchemaTypeName,
    JsonSchemaValidationError,
    JsonSchemaValidationResult,
    JsonSchemaValidationStatus,
    JsonSchemaValue,
  } from './json-schema-editor.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Implementation from './json-schema-editor-impl.svelte';
  import SchemaView from './schema-view.svelte';
  import type {
    JsonSchemaEditorEditableProps,
    JsonSchemaEditorProps,
  } from './json-schema-editor.types.ts';
  import type { SchemaViewProps } from './schema-view.types.ts';
  import './json-schema-editor.css';

  let {
    view = $bindable('form'),
    readonly = false,
    class: className,
    ...rest
  }: JsonSchemaEditorProps = $props();

  const mergedClassName = $derived(classNames(className));
  function readableSchema(input: unknown): unknown {
    if (typeof input !== 'string') return input;
    try {
      return JSON.parse(input);
    } catch {
      return input;
    }
  }
  const readonlyProps = $derived.by(() => {
    const {
      original: _original,
      schemaKey: _schemaKey,
      variant: _variant,
      maxHistory: _maxHistory,
      draftOverride: _draftOverride,
      onSchemaChange: _onSchemaChange,
      onValueChangeRequest: _onValueChangeRequest,
      onRevert: _onRevert,
      onValidate: _onValidate,
      defaultSchema,
      ...attributes
    } = rest as JsonSchemaEditorEditableProps & Partial<SchemaViewProps>;
    return {
      ...attributes,
      schema: readableSchema(rest.schema === undefined ? (defaultSchema ?? {}) : rest.schema),
      class: mergedClassName,
    } as SchemaViewProps;
  });
</script>

{#if readonly}
  <SchemaView {...readonlyProps} />
{:else}
  <Implementation bind:view class={mergedClassName} {...rest as JsonSchemaEditorEditableProps} />
{/if}
