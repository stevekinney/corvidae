import type { HTMLAttributes } from 'svelte/elements';
import type {
  JsonSchemaEditorChangeEvent,
  JsonSchemaEditorRevertEvent,
  JsonSchemaEditorView,
  JsonSchemaKnownDraft,
  JsonSchemaValidationResult,
  JsonSchemaValue,
} from './json-schema-editor-types.ts';

export type {
  JsonSchemaDraft,
  JsonSchemaEditorChangeEvent,
  JsonSchemaEditorMode,
  JsonSchemaEditorRevertEvent,
  JsonSchemaEditorView,
  JsonSchemaKnownDraft,
  JsonSchemaTypeName,
  JsonSchemaValidationError,
  JsonSchemaValidationResult,
  JsonSchemaValidationStatus,
  JsonSchemaValue,
} from './json-schema-editor-types.ts';

type JsonSchemaEditorCommonProps = {
  /** Required for ARIA wiring. */
  id: string;
  /** Accessible name for the editor region and its view controls. */
  label?: string;
  /** Optional explicit baseline; defaults to the initial schema input. */
  original?: JsonSchemaValue | string;
  /** Changing this triggers a full reset (history clears). */
  schemaKey?: string;
  /** Active view: form / json / diff. Bindable. */
  view?: JsonSchemaEditorView;
  /** Read-only mode disables all mutations. */
  readonly?: boolean;
  /**
   * `document` (the default) is the whole editor: its validity toolbar, the Form, JSON and Diff
   * views, and the schema's title, description and type. `fields` is the fields table alone, for
   * an object schema whose page already says what it is: Field, Type, Description and Required,
   * each row's actions, and "Add a field", with no document chrome around it.
   * `fields-with-json` adds Form and JSON schema tabs to that table.
   * @default 'document'
   */
  variant?: 'document' | 'fields' | 'fields-with-json';
  /** Maximum history entries (default 100). */
  maxHistory?: number;
  /** Force a draft override regardless of $schema. */
  draftOverride?: JsonSchemaKnownDraft;
  /** With `schema`, activates controlled state and requests each committed parent update. */
  onValueChangeRequest?: (event: JsonSchemaEditorChangeEvent) => unknown;
  onRevert?: (event: JsonSchemaEditorRevertEvent) => void;
  onValidate?: (result: JsonSchemaValidationResult) => void;
  /** Additional class merged onto the `.cinder-jse` root element. */
  class?: string;
};

/** Parent-owned schema state. Every editor commit requests a parent update. */
type ControlledJsonSchemaEditorProps = {
  /** Current schema. With `onValueChangeRequest`, parent-owned; otherwise, a local initial value. */
  schema: JsonSchemaValue | string;
  /**
   * Request that the parent replace `schema` with a committed editor value.
   * The parent may respond asynchronously; it must eventually provide the
   * accepted or replacement schema so the editor can reconcile the request.
   * Return that schema, or a promise for it, to settle an unchanged rejection.
   * A later commit is restored to the parent schema until that response arrives.
   */
  onValueChangeRequest: (event: JsonSchemaEditorChangeEvent) => unknown;
  /** Observe a committed schema change: locally immediately, or after controlled acceptance. */
  onSchemaChange?: (event: JsonSchemaEditorChangeEvent) => void;
  /** Omit `schema` to use this as the initial value of an uncontrolled editor. */
  defaultSchema?: never;
};

/** Locally managed editor initialized from an explicitly supplied schema. */
type SchemaSeededJsonSchemaEditorProps = {
  schema: JsonSchemaValue | string;
  defaultSchema?: never;
  onValueChangeRequest?: never;
  onSchemaChange?: (event: JsonSchemaEditorChangeEvent) => void;
};

/** Component-owned schema state initialized once from `defaultSchema`. */
type UncontrolledJsonSchemaEditorProps = {
  /** Initial schema for an uncontrolled editor. Defaults to an empty schema. */
  defaultSchema?: JsonSchemaValue | string;
  /** `defaultSchema` is only an initial value; omit `schema` for local state ownership. */
  schema?: never;
  /** Controlled editors alone request a parent state update. */
  onValueChangeRequest?: never;
  /** Observe committed changes without taking control of the schema value. */
  onSchemaChange?: (event: JsonSchemaEditorChangeEvent) => void;
};

/** Props for the JsonSchemaEditor component. */
export type JsonSchemaEditorEditableProps = JsonSchemaEditorCommonProps &
  (
    | ControlledJsonSchemaEditorProps
    | SchemaSeededJsonSchemaEditorProps
    | UncontrolledJsonSchemaEditorProps
  );

/** Read-only projection of a schema without editing controls or validation. */
export type JsonSchemaEditorReadonlyProps = Omit<
  HTMLAttributes<HTMLElement>,
  'class' | 'children'
> & {
  readonly: true;
  schema: unknown;
  id?: string;
  label?: string;
  maxDepth?: number;
  rawLabel?: string;
  layout?: 'table' | 'rows';
  raw?: 'collapsed' | 'beside' | 'none';
  emptyLabel?: string;
  caption?: string;
  class?: string;
  view?: never;
};

export type JsonSchemaEditorProps = JsonSchemaEditorEditableProps | JsonSchemaEditorReadonlyProps;

/** Component-specific props for the generated public schema and documentation. */
export type JsonSchemaEditorSchemaProps = Omit<JsonSchemaEditorCommonProps, 'id'> & {
  /** Required for editing and optional for the read-only projection. */
  id?: string;
  /**
   * Schema to edit or display. Read-only mode also accepts absent and non-object values.
   * @schemaPermissive
   */
  schema?: unknown;
  /** Initial schema for an uncontrolled editor. */
  defaultSchema?: JsonSchemaValue | string;
  /** Observe an accepted schema change. */
  onSchemaChange?: (event: JsonSchemaEditorChangeEvent) => void;
  /** Maximum number of nested levels projected in read-only mode. */
  maxDepth?: number;
  /** Label for the raw schema document in read-only mode. */
  rawLabel?: string;
  /** Present read-only fields as a table or unframed rows. */
  layout?: 'table' | 'rows';
  /** Placement of the raw document in read-only mode. */
  raw?: 'collapsed' | 'beside' | 'none';
  /** Label shown when the read-only schema has no fields. */
  emptyLabel?: string;
  /** Optional note below the read-only fields. */
  caption?: string;
};
