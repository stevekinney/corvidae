import { expect, test } from 'bun:test';

import { appendMessages, createConversationHistory, toOpenAIResponsesInput } from './index.ts';
import { runRuntimeSmoke } from './runtime-smoke.ts';

test('conversationalist runtime smoke', async () => {
  runRuntimeSmoke();
  expect(true).toBe(true);
});

test('conversationalist converts a conversation to Responses input', () => {
  const conversation = appendMessages(
    createConversationHistory(),
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hello' },
  );
  expect(toOpenAIResponsesInput(conversation)).toMatchObject({
    instructions: [{ role: 'system', content: 'Be brief.' }],
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }],
  });
});
