import { z } from 'zod';

/** Short enough for the reviewer's summary, which quotes the value, to fit the protocol's limit. */
const maximumValueLength = 1_000;

/**
 * The arguments the gated tool accepts. The tool and the revision Signal both check against this,
 * and Workflow code imports it, so this module depends only on `zod`.
 */
export const toolArgumentsSchema = z.strictObject({ value: z.string().max(maximumValueLength) });

/** A withdrawal reason the approval state can report. */
export const withdrawalReasonSchema = z.string().max(2_000);
