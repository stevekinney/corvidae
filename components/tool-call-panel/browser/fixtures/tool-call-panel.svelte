<script lang="ts">
  import { default as ToolCallPanel } from '@lostgradient/tool-call-panel/components/tool-call-panel/index.ts';
</script>

<ToolCallPanel
  placement="docked"
  name="Send email"
  identifier="send-email"
  status="done"
  duration="0.8s"
  summary="Sent the weekly report to the team."
  input={{ to: 'team@example.com', subject: 'Weekly report', attachments: ['report.pdf'] }}
  result={{ messageId: 'msg-4471', delivered: true }}
/>
