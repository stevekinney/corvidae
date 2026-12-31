/**
 * What an agent is called where a person reads it, wherever Bureau says it: its listing in
 * `bureau.agents.list`, and the notifications Bureau writes.
 *
 * @module agent-display-name
 */
import type { AgentListing } from './agent-file-catalog';

/**
 * The name `listing` goes by: a file agent's own name, and for one defined in code the title its
 * plugin gave it, else the name the definition carries, else its id.
 */
export function agentDisplayName(
  listing: AgentListing,
  agent: { readonly name: string } | undefined,
): string {
  if (listing.source === 'file') return listing.name;
  if (listing.title !== undefined) return listing.title;
  return agent === undefined || agent.name === '' || agent.name === '(agent)'
    ? listing.id
    : agent.name;
}
