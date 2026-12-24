/**
 * What an opened step says: what it was given and what came of it, in the words a person reads. The
 * engine keeps both as text. A workflow file's step also carries the engine's own envelope around
 * its input (what started the run, the step before it, its address), which is only ever raw data.
 */
import type { WorkflowTimelineEntry } from '@lostgradient/weft';

import { oneLine } from '~/src/lib/one-line.ts';
import { displayDocumentActivityInput } from '~/src/lib/run-diagnostic-display.ts';
import { parseStepSummary } from './step-presentation.ts';

/** What a step that asks an agent sent it. */
export interface StepPrompt {
  readonly agent: string;
  readonly message: string;
}

/** What an agent answered: its words, or the data it was asked to give back. */
export type StepAnswer =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'data'; readonly data: unknown };

/** A step's input as `PayloadInspector` takes it. */
export interface StepInput {
  /** The input as the engine kept it, for the JSON view. */
  readonly stored: string;
  /** What the Fields view lays out, or `undefined` for the input as kept. */
  readonly fields: unknown;
  /** The keys of `fields` that only the JSON view shows. */
  readonly jsonOnly: readonly string[];
}

/** What an opened step shows. */
export interface StepContents {
  readonly input: StepInput;
  /** What the step asked an agent, or `undefined` for a step that asked none. */
  readonly prompt: StepPrompt | undefined;
  /** What that agent answered, or `undefined` when there is no answer that reads as one. */
  readonly answer: StepAnswer | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The envelope the engine puts around the input of a workflow file's step, when this is one. */
function envelopeOf(parsed: unknown): Record<string, unknown> | undefined {
  return isRecord(parsed) &&
    typeof parsed['stepAddress'] === 'string' &&
    ['input', 'trigger', 'previous'].every((key) => Object.hasOwn(parsed, key))
    ? parsed
    : undefined;
}

/** The input inside an envelope as fields, with the envelope's own keys left to the JSON view. */
function unwrapped(stored: string, envelope: Record<string, unknown>): StepInput {
  const { input, ...rest } = envelope;
  const given = isRecord(input) ? input : input === null ? {} : { input };
  const engineOnly = Object.entries(rest).filter(([key]) => !Object.hasOwn(given, key));
  return {
    stored,
    fields: { ...given, ...Object.fromEntries(engineOnly) },
    jsonOnly: engineOnly.map(([key]) => key),
  };
}

function promptOf(entry: WorkflowTimelineEntry, input: unknown): StepPrompt | undefined {
  if (entry.operationLabel !== 'agent' || !isRecord(input)) return undefined;
  const { agent, message } = input;
  return typeof agent === 'string' && typeof message === 'string' ? { agent, message } : undefined;
}

function answerOf(summary: string | undefined): StepAnswer | undefined {
  const result = summary === undefined ? undefined : parseStepSummary(summary);
  if (!isRecord(result) || typeof result['content'] !== 'string') return undefined;
  const data = result['output'];
  return data === null || data === undefined
    ? { kind: 'text', text: result['content'] }
    : { kind: 'data', data };
}

/**
 * What `entry` shows when it is opened. `documentWorkflowId` is the run's identifier when it is a
 * run of a workflow file; a step of a code workflow has no envelope and asks no agent this way.
 */
export function stepContents(
  entry: WorkflowTimelineEntry,
  documentWorkflowId: string | undefined,
): StepContents {
  const ofFile = documentWorkflowId !== undefined && entry.operationType === 'activity';
  const stored = ofFile
    ? displayDocumentActivityInput(entry.inputSummary, documentWorkflowId)
    : entry.inputSummary;
  const envelope = ofFile ? envelopeOf(parseStepSummary(stored)) : undefined;
  if (envelope === undefined) {
    return {
      input: { stored, fields: undefined, jsonOnly: [] },
      prompt: undefined,
      answer: undefined,
    };
  }
  const prompt = promptOf(entry, envelope['input']);
  return {
    input: unwrapped(stored, envelope),
    prompt,
    answer: prompt === undefined ? undefined : answerOf(entry.outputSummary),
  };
}

/** Why a step failed, in its own words: never the error's JSON, which the raw payloads keep. */
export function stepErrorSentence(summary: string): string {
  const parsed = parseStepSummary(summary);
  const message = typeof parsed === 'string' ? parsed : summary;
  return oneLine(message, { keepParenthetical: true }) || message;
}
