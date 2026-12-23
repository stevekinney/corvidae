/** How risky an approval's call is, as an approval action carries it. */
export type ApprovalRisk = 'low' | 'medium' | 'high';

/** The tool's tier in the catalog, by the name an approval carries, or `undefined` when unlisted. */
export function tierOfTool<Tier extends string | null>(
  toolName: string,
  tools: readonly { readonly name: string; readonly tier: Tier }[] | undefined,
): Tier | undefined {
  // A model calls the namespaced `bureau:workflows-create` as `bureau__workflows-create`.
  return tools?.find(
    (tool) => tool.name === toolName || tool.name.replaceAll(':', '__') === toolName,
  )?.tier;
}

/**
 * How risky a call is, everywhere an approval is shown: the tool's own tier when the catalog gives
 * one, else the risk its approval carries. The tier comes first because Armorer writes `high` on
 * every approval whose policy declares no risk, so an ordinary tool that asks arrives as `high`.
 */
export function approvalRisk(tier: string | null | undefined, declared: ApprovalRisk): ApprovalRisk;
/** The same, for an approval that may carry no risk: `undefined` when the tool has no tier either. */
export function approvalRisk(
  tier: string | null | undefined,
  declared: ApprovalRisk | undefined,
): ApprovalRisk | undefined;
export function approvalRisk(
  tier: string | null | undefined,
  declared: ApprovalRisk | undefined,
): ApprovalRisk | undefined {
  if (tier === 'dangerous') return 'high';
  if (tier === 'mutating') return 'medium';
  if (tier === 'read-only') return 'low';
  return declared;
}
