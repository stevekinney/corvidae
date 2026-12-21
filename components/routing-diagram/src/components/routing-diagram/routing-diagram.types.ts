/** A selectable stage. Its identifier only needs to be unique within its path. */
export type RoutingDiagramNode = {
  /** Identifier unique within the path. */
  id: string;
  /** Visible stage name. */
  name: string;
  /** Optional marker shown alongside the name. */
  marker?: string;
};

/** Stages in signal order or side by side between a common input and output. */
export type RoutingDiagramPath = {
  /** Identifier unique within the diagram. */
  id: string;
  /** Accessible path label. */
  label: string;
  /** Name of the path input. */
  input: string;
  /** Name of the path output. */
  output: string;
  /** Stages displayed between the endpoints. */
  nodes: readonly RoutingDiagramNode[];
  /** Arrange stages in parallel rather than sequentially. */
  parallel?: boolean;
};

/** Routes and activation behavior for a signal diagram. */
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
