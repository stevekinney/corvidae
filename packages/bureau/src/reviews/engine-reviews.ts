import type { BureauReviews } from '../bureau-types/reviews.ts';
import type { AgentExecutionReviews } from '../weft-execution-driver.ts';

/**
 * `bureau.reviews` on a Bureau whose execution engine holds the reviews of its own runs
 * (COR-3184): a review ID the engine claims is read and decided by the engine, and never reaches
 * Weft; every other ID is Weft's, as before. `list()` stays Weft's and synchronous; `listPending`
 * adds the engine's pending reviews after Weft's. Like `bureau.reviews` on Weft, nothing here
 * authorizes a caller.
 */
export function routeEngineReviews(
  weft: BureauReviews,
  engine: AgentExecutionReviews | undefined,
): BureauReviews {
  if (engine === undefined) return weft;
  const owned = (id: string) => engine.owns(id);
  return {
    ...weft,
    // A remembered grant is a Weft chat's; an engine's run keeps none (COR-3184).
    mayRemember: async (review) => (owned(review.id) ? false : weft.mayRemember(review)),
    listPending: async () => {
      const [fromWeft, fromEngine] = await Promise.all([weft.listPending(), engine.list()]);
      return [...fromWeft, ...fromEngine];
    },
    get: (id) => (owned(id) ? engine.get(id) : weft.get(id)),
    resolve: (input) => (owned(input.id) ? engine.resolve(input) : weft.resolve(input)),
  };
}
