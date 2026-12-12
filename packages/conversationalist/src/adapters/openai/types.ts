import type { ContentPartLineage } from '../../multi-modal';
import type { MessageInput, ToolCall } from '../../types';
import type { MediaExportOptions } from '../media';

export interface OpenAIConversationExportOptions extends MediaExportOptions {
  groupToolCalls?: boolean;
}

/**
 * OpenAI text content part.
 */
export interface OpenAITextContentPart {
  type: 'text';
  text: string;
}

/**
 * OpenAI image content part.
 */
export interface OpenAIImageContentPart {
  type: 'image_url';
  image_url: {
    url: string;
    detail?: 'auto' | 'low' | 'high';
  };
}

/**
 * OpenAI file content part: a document as a base64 data URL, optionally
 * named, or a Files-API id.
 */
export interface OpenAIFileContentPart {
  type: 'file';
  file: {
    file_data?: string;
    file_id?: string;
    filename?: string;
  };
}

/**
 * OpenAI content part union type.
 */
export type OpenAIContentPart =
  OpenAITextContentPart | OpenAIImageContentPart | OpenAIFileContentPart;

/**
 * Result of converting a conversation to OpenAI format: the wire messages, and
 * one lineage entry per media part delivered.
 */
export interface OpenAIExport {
  messages: OpenAIMessage[];
  lineage: readonly ContentPartLineage[];
}

/**
 * OpenAI tool call format.
 */
export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

/**
 * OpenAI system message format for the Chat Completions API.
 */
export interface OpenAISystemMessage {
  role: 'system';
  content: string | OpenAITextContentPart[];
  name?: string;
}

/**
 * OpenAI user message format for the Chat Completions API.
 */
export interface OpenAIUserMessage {
  role: 'user';
  content: string | OpenAIContentPart[];
  name?: string;
}

/**
 * OpenAI assistant message format for the Chat Completions API.
 */
export interface OpenAIAssistantMessage {
  role: 'assistant';
  content: string | OpenAITextContentPart[] | null;
  name?: string;
  tool_calls?: OpenAIToolCall[];
}

/**
 * OpenAI tool message format for the Chat Completions API.
 */
export interface OpenAIToolMessage {
  role: 'tool';
  content: string | OpenAITextContentPart[];
  tool_call_id: string;
}

/**
 * OpenAI message format for the Chat Completions API.
 */
export type OpenAIMessage =
  OpenAISystemMessage | OpenAIUserMessage | OpenAIAssistantMessage | OpenAIToolMessage;

/**
 * The key under which a Responses reasoning item travels in an assistant message's metadata.
 * The item is kept whole, without its identifier, and sent back unchanged.
 */
export const OPENAI_RESPONSES_REASONING_METADATA_KEY = 'openaiResponsesReasoning';

/** A Responses `input_text` part. */
export interface OpenAIResponsesInputTextPart {
  type: 'input_text';
  text: string;
}

/** A Responses `input_image` part. */
export interface OpenAIResponsesInputImagePart {
  type: 'input_image';
  image_url?: string;
  file_id?: string;
  detail: 'auto' | 'low' | 'high';
}

/** A Responses `input_file` part. */
export interface OpenAIResponsesInputFilePart {
  type: 'input_file';
  file_data?: string;
  file_id?: string;
  filename?: string;
}

/** A Responses user content part. */
export type OpenAIResponsesInputPart =
  OpenAIResponsesInputTextPart | OpenAIResponsesInputImagePart | OpenAIResponsesInputFilePart;

/** A user message item of a Responses request's `input`. */
export interface OpenAIResponsesUserItem {
  type: 'message';
  role: 'user';
  content: OpenAIResponsesInputPart[];
}

/** An assistant message item of a Responses request's `input`. */
export interface OpenAIResponsesAssistantItem {
  type: 'message';
  role: 'assistant';
  content: string;
}

/** A model-requested function call, keyed by `call_id`. */
export interface OpenAIResponsesFunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

/** A function call's result, keyed by the `call_id` of its call. */
export interface OpenAIResponsesFunctionCallOutputItem {
  type: 'function_call_output';
  call_id: string;
  output: string | OpenAIResponsesInputTextPart[];
}

/**
 * A reasoning item as the API returned it, minus its identifier. Its other fields, the encrypted
 * content included, are the provider's and are sent back unchanged.
 */
export interface OpenAIResponsesReasoningItem {
  type: 'reasoning';
  summary: unknown[];
  encrypted_content?: string | null;
  [key: string]: unknown;
}

/** One item of a Responses request's `input`. */
export type OpenAIResponsesInputItem =
  | OpenAIResponsesUserItem
  | OpenAIResponsesAssistantItem
  | OpenAIResponsesFunctionCallItem
  | OpenAIResponsesFunctionCallOutputItem
  | OpenAIResponsesReasoningItem;

/** System or developer content, returned apart from the input items. */
export interface OpenAIResponsesInstruction {
  role: 'system' | 'developer';
  content: string;
}

/**
 * Result of converting a conversation to Responses input: system and developer content in order,
 * the input items in order, and one lineage entry per media part delivered.
 */
export interface OpenAIResponsesExport {
  instructions: OpenAIResponsesInstruction[];
  input: OpenAIResponsesInputItem[];
  lineage: readonly ContentPartLineage[];
}

/** The output items of a Responses response that Conversationalist reads. */
export type OpenAIResponsesOutputItem =
  | {
      type: 'message';
      role?: 'assistant';
      content: ReadonlyArray<{ type: string; text?: string; refusal?: string }>;
    }
  | { type: 'function_call'; call_id?: string; name: string; arguments: string }
  | { type: 'reasoning'; [key: string]: unknown };

/**
 * What a Responses output converts to: conversation messages in output order, the tool calls
 * among them, and every item left out.
 */
export interface OpenAIResponsesImport {
  messages: MessageInput[];
  toolCalls: ToolCall[];
  skipped: unknown[];
}
