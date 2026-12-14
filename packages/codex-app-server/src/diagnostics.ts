/**
 * Something the client skipped or noticed and did not throw about. The hook receives these in the
 * order they happen; a hook that throws is ignored, so it can never break the connection.
 */
export type CodexDiagnostic =
  | { readonly kind: 'invalid-json'; readonly line: string; readonly reason: string }
  | { readonly kind: 'invalid-message'; readonly line: string }
  | { readonly kind: 'unknown-response'; readonly id: string | number }
  | { readonly kind: 'unhandled-notification'; readonly method: string }
  | { readonly kind: 'unrouted-notification'; readonly method: string; readonly turnId?: string }
  | { readonly kind: 'unsupported-server-request'; readonly method: string }
  | { readonly kind: 'approval-handler-failed'; readonly method: string; readonly reason: string }
  | {
      readonly kind: 'invalid-approval-decision';
      readonly method: string;
      readonly decision: unknown;
    }
  | {
      readonly kind: 'newer-server';
      readonly requiredVersion: string;
      readonly actualVersion: string;
    }
  | { readonly kind: 'standard-error'; readonly text: string };

export type CodexDiagnosticHook = (diagnostic: CodexDiagnostic) => void;

/** At most this much of a bad line goes into a diagnostic, so a huge one is not copied around. */
const PREVIEW_LENGTH = 200;

export function preview(line: string): string {
  return line.length <= PREVIEW_LENGTH ? line : `${line.slice(0, PREVIEW_LENGTH)}...`;
}

export function reporter(hook: CodexDiagnosticHook | undefined): CodexDiagnosticHook {
  return (diagnostic) => {
    if (hook === undefined) return;
    try {
      hook(diagnostic);
    } catch {
      // A diagnostics hook is an observer; its failure must not become the connection's.
    }
  };
}
