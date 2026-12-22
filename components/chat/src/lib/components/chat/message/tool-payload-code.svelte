<script lang="ts" module>
  export type ToolPayloadCodeProps = {
    /** Structured payload text to render. */
    code: string;
    /** Whether the code block shows its `JSON` language label. Default `true`. */
    languageLabelVisible?: boolean;
    /** Additional CSS class. */
    class?: string;
  };
</script>

<script lang="ts">
  import { CodeBlock } from '@lostgradient/cinder';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  let { code, languageLabelVisible = true, class: className }: ToolPayloadCodeProps = $props();
</script>

<div class={classNames('tool-payload-code', className)}>
  <CodeBlock {code} language="json" {languageLabelVisible} wrap />
</div>

<style>
  .tool-payload-code {
    inline-size: 100%;
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .tool-payload-code :global(.cinder-code-block) {
    inline-size: 100%;
    border: 1px solid var(--cinder-border);
  }

  /* Keep JSON values visible on a phone. Long payloads scroll vertically in the
   * code block's own focusable viewport, as they do in the reasoning block. */
  .tool-payload-code :global(.cinder-code-block__viewport) {
    max-block-size: 16rem;
    overflow-y: auto;
  }
</style>
