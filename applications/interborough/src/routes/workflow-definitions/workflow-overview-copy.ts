/** Copy owned only by the Workflow Overview's schema headings and raw-schema dialog. */
export const WORKFLOW_OVERVIEW_COPY = {
  /** Names each schema action distinctly for assistive technology. */
  viewSchemaLabel: (label: string): string => `View ${label} JSON Schema`,
  /** Each in-section raw-schema panel has its own copy control. */
  copySchemaLabel: (label: string): string => `Copy ${label} JSON Schema`,
};
