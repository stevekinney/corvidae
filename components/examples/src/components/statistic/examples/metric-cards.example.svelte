<script lang="ts" module>
  export const title = 'Metric cards with a trend';
  export const description =
    'A trend draws a small decorative sparkline coloured by the sentiment of the change. It sits beside the value in a wide card and under it in a narrow one, and the caption states the movement in words because the line is hidden from assistive technology.';
</script>

<script lang="ts">
  import { Card, Statistic } from '@lostgradient/cinder';
</script>

<div
  style="display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: var(--cinder-space-4);"
>
  <Card>
    <Statistic
      label="Revenue"
      value={48250}
      valueFormatOptions={{ style: 'currency', currency: 'USD', maximumFractionDigits: 0 }}
      trend={[31, 34, 33, 38, 41, 44, 48]}
      change={{
        value: '4.75%',
        direction: 'up',
        sentiment: 'good',
        description: 'from last month',
      }}
      caption="Rising for seven weeks"
    />
  </Card>
  <Card>
    <Statistic
      label="Churn"
      value="2.1%"
      trend={[3.4, 3.1, 3.2, 2.8, 2.6, 2.3, 2.1]}
      change={{
        value: '0.3%',
        direction: 'down',
        sentiment: 'good',
        description: 'from last month',
      }}
      caption="Falling for seven weeks"
    />
  </Card>
  <Card>
    <Statistic
      label="Active seats"
      value={8}
      trend={[8, 8, 8, 8, 8, 8, 8]}
      change={{ value: '0', direction: 'neutral', description: 'from last month' }}
      caption="Unchanged for seven weeks"
    />
  </Card>
</div>
