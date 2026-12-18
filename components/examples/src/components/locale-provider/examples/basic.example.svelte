<script lang="ts" module>
  export const title = 'Numbers in two locales';
  export const description =
    'LocaleProvider sets the default locale for every locale-aware descendant, so a Statistic formats the same number with the grouping and decimal marks its reader expects.';
</script>

<script lang="ts">
  import { Card, LocaleProvider, Statistic } from '@lostgradient/cinder';
</script>

<div
  style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--cinder-space-4);"
>
  <LocaleProvider locale="en-US">
    <Card>
      <Statistic label="Orders (en-US)" value={1234567.89} />
    </Card>
  </LocaleProvider>
  <LocaleProvider locale="de-DE">
    <Card>
      <Statistic label="Bestellungen (de-DE)" value={1234567.89} />
    </Card>
  </LocaleProvider>
</div>
