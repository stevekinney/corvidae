import { displayStack } from './run-diagnostic-display.ts';

/** One line of a stack: the function, when the engine names it, and the file with its position. */
export interface ErrorFrame {
  readonly name?: string;
  readonly location: string;
}

/** What an engine's stack holds, in the order it says it. */
export type ErrorPart =
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'data'; readonly json: string }
  | { readonly kind: 'frames'; readonly frames: readonly ErrorFrame[] };

/** A frame's folder is masked as `[path]/` in the full text; a row of its own needs only the file. */
const MASKED_FOLDER = /^\[path\]\//;

function frameOf(line: string): ErrorFrame | undefined {
  const frame = /^\s*at\s+(.+)$/.exec(line)?.[1]?.trim();
  if (frame !== undefined) {
    const named = /^(.*\S)\s+\((.+)\)$/.exec(frame);
    if (named?.[1] !== undefined && named[2] !== undefined) {
      return { name: named[1], location: named[2].replace(MASKED_FOLDER, '') };
    }
    return { location: frame.replace(MASKED_FOLDER, '') };
  }
  // Firefox and Safari write `name@file:line:column`.
  const other = /^\s*([^\s@]*)@(\S.*:\d+(?::\d+)?)$/.exec(line);
  if (other?.[2] === undefined) return undefined;
  const location = other[2].replace(MASKED_FOLDER, '');
  return other[1] ? { name: other[1], location } : { location };
}

/** Splits a message from the JSON object it ends with, which is then laid out over lines. */
function messageParts(message: string): ErrorPart[] {
  const text = message.trim();
  if (text === '') return [];
  for (let at = text.indexOf('{'); at !== -1; at = text.indexOf('{', at + 1)) {
    try {
      const json = JSON.stringify(JSON.parse(text.slice(at)), null, 2);
      const before = text.slice(0, at).trim().replace(/:$/, '');
      return [
        ...(before === '' ? [] : [{ kind: 'message', text: before } as const]),
        { kind: 'data', json },
      ];
    } catch {
      // Not the start of the object the message ends with: try the next brace.
    }
  }
  return [{ kind: 'message', text }];
}

/** Reads a stack into its messages, the data they carry and its frames, with no absolute path. */
export function errorParts(stack: string): ErrorPart[] {
  const parts: ErrorPart[] = [];
  let message: string[] = [];
  let frames: ErrorFrame[] = [];
  const endMessage = (): void => {
    parts.push(...messageParts(message.join('\n')));
    message = [];
  };
  const endFrames = (): void => {
    if (frames.length > 0) parts.push({ kind: 'frames', frames });
    frames = [];
  };
  for (const line of displayStack(stack).split('\n')) {
    const frame = frameOf(line);
    if (frame === undefined) {
      if (line.trim() !== '') endFrames();
      message.push(line);
    } else {
      endMessage();
      frames.push(frame);
    }
  }
  endFrames();
  endMessage();
  return parts;
}
