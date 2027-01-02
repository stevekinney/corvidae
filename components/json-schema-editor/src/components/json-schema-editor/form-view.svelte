<script lang="ts" module>
  import type { Snippet } from 'svelte';

  import type { EditorState } from './json-schema-editor-state.types.ts';
  import type { EnumDraft } from './enum-editor.svelte';

  export type FormViewProps = {
    state: EditorState;
    idPrefix: string;
    enumDrafts: Record<string, Record<number, EnumDraft>>;
    historyRevision?: number;
    onvalidationErrorcount?: ((count: number) => void) | undefined;
    onEnumDraftsChange: (next: Record<string, Record<number, EnumDraft>>) => void;
    onApplyJsonDraft: () => Promise<void>;
    children?: Snippet | undefined;
    detailsVisible?: boolean;
    class?: string;
  };
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Alert from '@lostgradient/alert/components/alert/alert.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Collapsible from '@lostgradient/collapsible/components/collapsible/collapsible.svelte';
  import EmptyState from '@lostgradient/empty-state/components/empty-state/empty-state.svelte';
  import PropertyEditor from './property-editor.svelte';

  let {
    state,
    idPrefix,
    enumDrafts,
    historyRevision = 0,
    onvalidationErrorcount,
    onEnumDraftsChange,
    onApplyJsonDraft,
    children,
    detailsVisible = false,
    class: className,
  }: FormViewProps = $props();

  // Snapshot the committed schema each render so changes propagate via the
  // value prop on PropertyEditor. We don't pass the live committed schema by
  // reference; PropertyEditor produces a brand-new object on each commit.
  const rootSchema = $derived(state.committedSchema);
</script>

<div class={classNames('cinder-jse-form-view', className)}>
  {#if state.jsonDraftIsDirty}
    <Alert variant="warning">
      <p>The JSON view has uncommitted changes. Apply or discard them to edit in the form.</p>
      <div class="cinder-jse-dirty-actions">
        <Button variant="primary" size="sm" onclick={() => void onApplyJsonDraft()}>
          Apply JSON
        </Button>
        <Button variant="secondary" size="sm" onclick={() => state.discardJsonDraft()}>
          Discard JSON
        </Button>
      </div>
    </Alert>
  {/if}

  {#if rootSchema === null}
    <EmptyState
      title="Schema not loaded"
      description={state.originalLoadError ??
        'The current input could not be parsed. Edit the JSON view to set a valid schema.'}
    />
  {:else if children}
    {@render children()}
    {#if detailsVisible}<Collapsible lazy variant="flat" trigger="Schema details">
        <PropertyEditor
          {idPrefix}
          path=""
          depth={0}
          hideProperties
          readonly={state.readonly || state.jsonDraftIsDirty}
          value={rootSchema}
          {enumDrafts}
          {historyRevision}
          {onvalidationErrorcount}
          {onEnumDraftsChange}
          onValueChange={(next, options) => state.commitFromForm(next, options)}
        />
      </Collapsible>{/if}
  {:else}
    <PropertyEditor
      {idPrefix}
      path=""
      depth={0}
      readonly={state.readonly || state.jsonDraftIsDirty}
      value={rootSchema}
      {enumDrafts}
      {historyRevision}
      {onvalidationErrorcount}
      {onEnumDraftsChange}
      onValueChange={(next, options) => state.commitFromForm(next, options)}
    />
  {/if}
</div>
