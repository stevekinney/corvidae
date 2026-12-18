<script lang="ts" module>
  export const title = 'Saga compensation';
  export const description =
    'A saga where a later step compensates (reverses) an earlier forward step by id. The compensating step renders inset beneath its forward step with a dashed reversal connector.';
</script>

<script lang="ts">
  import { RunStepTimeline, type RunStepTimelineEntry } from '@lostgradient/cinder';

  const steps: RunStepTimelineEntry[] = [
    {
      id: 'charge',
      label: 'Charge customer card',
      status: 'succeeded',
      duration: '1s',
    },
    {
      id: 'reserve-seat',
      label: 'Reserve seat',
      status: 'failed',
      duration: '2s',
      note: { tone: 'danger', lines: ['Seat 14C was taken before the reservation committed.'] },
      details: [
        {
          type: 'text',
          id: 'err',
          label: 'Error output',
          content: 'ReservationConflict: seat 14C, flight QX204\n  at reserve (booking.ts:88)',
        },
      ],
    },
    {
      id: 'refund',
      label: 'Refund customer card',
      status: 'succeeded',
      compensates: 'charge',
      duration: '1s',
    },
  ];
</script>

<RunStepTimeline {steps} label="Booking saga" />
