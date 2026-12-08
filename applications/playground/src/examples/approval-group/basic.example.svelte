<script lang="ts" module>
  export const title = 'Grouped approvals';
  export const description = 'Review related requests together in a shared group.';
</script>

<script lang="ts">
  import { ApprovalCard, ApprovalGroup } from '@lostgradient/cinder';

  const requests = [
    {
      id: 'report',
      question: 'Share the weekly report?',
      consequence: 'Sends the report to the project team',
    },
    {
      id: 'summary',
      question: 'Archive the previous summary?',
      consequence: 'Moves the summary to the project archive',
    },
  ];
</script>

<ApprovalGroup heading="2 approvals waiting">
  {#each requests as request (request.id)}
    <div>
      <ApprovalCard
        layout="row"
        question={request.question}
        tool={{ name: request.id, risk: 'medium' }}
        source="Project assistant"
        requestedAt="2026-11-02T10:38:00.000Z"
        now={new Date('2026-11-02T10:42:00.000Z')}
        consequence={request.consequence}
        operation={{ kind: 'other' }}
        policyVersion="project"
        idempotencyKey={request.id}
        state="pending"
        onResolve={() => undefined}
      />
    </div>
  {/each}
</ApprovalGroup>
