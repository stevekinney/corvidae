<!--
  The forms NewsletterSignup and GroupedList draw themselves, posting natively (COR-3462). It reads no
  browser global, so `unhydrated-own-forms.playwright.ts` renders this file on the server and serves
  the HTML without scripts, and the fixture host mounts it for the hydrated case.
-->
<script lang="ts">
  import { GroupedList, NewsletterSignup } from '@lostgradient/cinder';
</script>

<NewsletterSignup
  action="/server-rendered/own-forms/subscribe"
  emailName="email_address"
  hiddenFields={{ tag: 'blog' }}
/>

<GroupedList
  header="Tasks"
  action="/server-rendered/own-forms/tasks"
  name="task"
  hiddenFields={{ list: 'errands' }}
/>
