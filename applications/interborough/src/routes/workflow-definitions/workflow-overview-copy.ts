/** Copy owned only by the Workflow Overview's schema headings and raw-schema dialog. */
export const WORKFLOW_OVERVIEW_COPY = {
  /** Names each schema action distinctly for assistive technology. */
  viewSchemaLabel: (label: string): string => `View ${label} JSON Schema`,
  /** The dialog title identifies the contract whose raw JSON is open. */
  schemaDialogTitle: (label: string): string => `${label} JSON Schema`,
  /** The schema dialog can contain one of two copy controls. */
  copySchemaLabel: (label: string): string => `Copy ${label} JSON Schema`,
};
