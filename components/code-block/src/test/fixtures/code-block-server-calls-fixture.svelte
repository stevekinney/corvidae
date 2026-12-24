<!--
  @component Two CodeBlocks over one asynchronous highlighter, and how often it was called.
-->
<script lang="ts">
  import CodeBlock from '../../components/code-block/code-block.svelte';

  let calls = 0;
  async function later(code: string): Promise<string> {
    calls += 1;
    return code;
  }
</script>

<CodeBlock code="a" language="typescript" highlighter={later} />
<CodeBlock code="b" language="typescript" highlighter={later} />
<output>{calls}</output>
