/**
 * Visual-regression fixtures for CodeEditor.
 *
 * `diagnostics` marks an error and a warning, each with its message under its line. `tab-indents`
 * and `long-document` are also what `code-editor-keyboard.playwright.ts` drives.
 */
export default [
  {
    name: 'diagnostics',
    host: './code-editor.fixture.svelte',
    props: {
      language: 'javascript',
      value:
        "// Runs when a review arrives.\nexport async function handle(review) {\n  const limit = 3;\n  return notify(review.owner, 'open');\n}",
      diagnostics: [
        { line: 3, message: 'Nothing reads this limit.', severity: 'warning' },
        { line: 4, message: 'notify is not defined.', severity: 'error' },
      ],
    },
  },
  {
    name: 'markdown',
    host: './code-editor.fixture.svelte',
    props: {
      language: 'markdown',
      value:
        '# Release helper\n\nSummarize the **changes**, then ask before posting.\n\n- Read the `changelog`.\n- Link each [pull request](https://example.com/pulls).',
    },
  },
  {
    name: 'tab-indents',
    host: './code-editor.fixture.svelte',
    props: { language: 'javascript', value: 'const a = 1;', tabIndents: true },
  },
  {
    name: 'long-document',
    host: './code-editor.fixture.svelte',
    props: { language: 'javascript', lines: 40 },
  },
  {
    name: 'read-only',
    host: './code-editor.fixture.svelte',
    props: {
      language: 'yaml',
      value: 'name: nightly\nretries: 3\nowner: platform',
      description: 'Set by the schedule. Edit it there.',
      readonly: true,
    },
  },
  {
    name: 'described-error',
    host: './code-editor.fixture.svelte',
    props: {
      language: 'javascript',
      value: "const limit = 3;\nnotify(owner, 'open');",
      description: 'Runs when a review arrives.',
      diagnostics: [{ line: 2, message: 'notify is not defined.', severity: 'error' }],
    },
  },
  {
    name: 'long-line',
    host: './code-editor.fixture.svelte',
    props: {
      language: 'javascript',
      wrap: 'off',
      value:
        "const message = 'A very long line of source that keeps going well past the edge of the editor at any width it is shown at.';\nsend(message);",
      diagnostics: [{ line: 1, message: 'This line is too long.', severity: 'error' }],
    },
  },
  {
    name: 'disabled',
    host: './code-editor.fixture.svelte',
    props: { language: 'yaml', value: 'name: nightly\nretries: 3', disabled: true },
  },
];
