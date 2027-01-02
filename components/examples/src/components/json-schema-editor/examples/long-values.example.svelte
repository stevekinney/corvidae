<script lang="ts" module>
  export const title = 'Long names and unbroken values';
  export const description =
    'A long field name wraps in its cell, so it is always read whole, with the required asterisk after it. A value with no spaces breaks inside its cell and never widens the grid. Shown here in a 36rem column on purpose: below 44rem of its own width the table restacks to the label and type on one line with the description below, and a wider container keeps three columns.';
</script>

<script lang="ts">
  import { JsonSchemaEditor } from '@lostgradient/cinder';

  const longValuesSchema = {
    type: 'object',
    required: ['order_notes_exceptionally_long_field_name_that_keeps_going_and_going'],
    properties: {
      order_notes_exceptionally_long_field_name_that_keeps_going_and_going: {
        type: 'string',
        description: 'Free text the agent reads before it answers.',
      },
      trackingCode: {
        enum: ['QmVkS3Jvbm9zUHJpbWVWZXJ0ZXhDb250cm9sbGVyU2Vzc2lvblRva2VuQmFzZTY0', 'other'],
        description: 'A carrier’s tracking code, kept exactly as given.',
      },
    },
  };
</script>

<div class="schema-view-long-values">
  <JsonSchemaEditor readonly schema={longValuesSchema} label="Order notes" />
</div>

<style>
  .schema-view-long-values {
    max-inline-size: 36rem;
  }
</style>
