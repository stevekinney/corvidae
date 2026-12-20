/** A selectable stage. Its identifier only needs to be unique within its path. */
export type RoutingDiagramNode = {
  id: string;
  name: string;
  marker?: string;
};

/** Stages in signal order or side by side between a common input and output. */
export type RoutingDiagramPath = {
  id: string;
  label: string;
  input: string;
  output: string;
  nodes: readonly RoutingDiagramNode[];
  parallel?: boolean;
};

export type RoutingDiagramProps = {
  /** Routes in display order, each with a unique identifier. */
  paths: readonly RoutingDiagramPath[];
  /** Visible description of a path without stages. */
  emptyText?: string;
  /** Called with the stage ID and its path ID on activation. Omit for a read-only diagram. */
  onNodeSelect?: (nodeId: string, pathId: string) => void;
  /** Additional class on the diagram. */
  class?: string;
};
