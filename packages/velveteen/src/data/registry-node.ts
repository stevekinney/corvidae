import type { RuntimeRegistry } from "./contract.ts";

type RuntimeNode = RuntimeRegistry["nodes"][number];

/** Resolve a registry node by index; an index outside the registry is a malformed payload. */
export function registryNode(
  registry: Pick<RuntimeRegistry, "nodes">,
  index: number,
): RuntimeNode {
  const node = registry.nodes[index];
  if (node === undefined) throw new Error("Unknown load node");
  return node;
}
