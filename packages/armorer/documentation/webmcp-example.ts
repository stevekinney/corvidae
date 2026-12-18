import { createTool, createToolbox } from 'armorer';
import { registerWebMCPTools, type WebMCPModelContext } from 'armorer/webmcp';
import { z } from 'zod';

/** Mount a device-independent page operation; the caller owns browser discovery. */
export function mountPrintSettings(context: WebMCPModelContext | undefined, signal?: AbortSignal) {
  let copies = 1;
  const toolbox = createToolbox([
    createTool({
      name: 'set_print_copies',
      description: 'Select the number of copies for the current document',
      input: z.object({ copies: z.number().int().min(1).max(10).describe('Number of copies') }),
      execute: async (input) => {
        copies = input.copies;
        return { copies };
      },
    }),
  ]);
  const dispose = registerWebMCPTools(toolbox, ['set_print_copies'], context, signal);
  return { dispose, readCopies: () => copies };
}
