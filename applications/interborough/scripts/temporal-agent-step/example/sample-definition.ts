import type { CreateAgentOptions } from '@lostgradient/operative';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

/** A deterministic example model and tool. The production Worker supplies its own definition. */
export function sampleDefinition(value: string, onStore?: () => void): CreateAgentOptions {
  const store = createTool({
    name: 'store_fixture',
    description: 'Store the synthetic fixture value.',
    input: z.object({ value: z.string() }),
    execute: async ({ value: storedValue }) => {
      onStore?.();
      return `stored:${storedValue}`;
    },
  });
  return {
    toolbox: createToolbox([store]),
    generate: async ({ conversation }) => {
      const result = conversation.getMessages().find((message) => message.role === 'tool-result');
      if (result === undefined) {
        return {
          content: '',
          toolCalls: [{ name: store.name, arguments: { value } }],
        };
      }
      const remembered = result.toolResult?.content;
      if (typeof remembered !== 'string') {
        throw new Error('The checkpoint lost the synthetic tool result.');
      }
      return { content: `Resumed with ${remembered}`, toolCalls: [] };
    },
  };
}
