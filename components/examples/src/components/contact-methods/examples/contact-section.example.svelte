<script lang="ts" module>
  export const title = 'Contact section with a form';
  export const description =
    'A Section over two columns: a contact form built from Cinder controls beside a list of contact methods. The submit handler and the success message are in the example; the privacy policy link sits under the consent checkbox because a checkbox label is plain text.';
</script>

<script lang="ts">
  import Mail from '@lucide/svelte/icons/mail';
  import MapPin from '@lucide/svelte/icons/map-pin';
  import Phone from '@lucide/svelte/icons/phone';
  import { tick } from 'svelte';
  import {
    Button,
    Callout,
    Checkbox,
    ContactMethods,
    Form,
    Grid,
    Input,
    Link,
    PhoneInput,
    Section,
    Stack,
    Textarea,
  } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const prefix = $derived(`${mountIdPrefix ?? uid}-contact`);

  let firstName = $state('');
  let lastName = $state('');
  let email = $state('');
  let phone = $state('');
  let sent = $state(false);
  let successElement: HTMLDivElement | undefined = $state();

  const items = [
    {
      id: 'email',
      icon: Mail,
      title: 'Email',
      value: 'hello@example.com',
      href: 'mailto:hello@example.com',
    },
    {
      id: 'phone',
      icon: Phone,
      title: 'Phone',
      description: 'Monday to Friday, 9 to 5.',
      value: '+1 (555) 555-0100',
      href: 'tel:+15555550100',
    },
    {
      id: 'office',
      icon: MapPin,
      title: 'Office',
      value: '100 Market Street, Suite 4, Springfield',
    },
  ];

  /** Stands in for the request that sends the message. */
  async function sendMessage(data: FormData): Promise<void> {
    await Promise.resolve(data);
  }

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    await sendMessage(new FormData(form));
    // The form is about to be removed; focus inside it would fall to the page body.
    sent = true;
    await tick();
    successElement?.focus();
  }
</script>

{#snippet none()}{/snippet}

<Section
  size="display"
  align="start"
  eyebrow="Contact"
  title="Talk to us"
  description="Tell us what you need and a person will reply within a day."
>
  <Grid columns="repeat(auto-fit, minmax(min(20rem, 100%), 1fr))" gap="var(--cinder-space-8)">
    {#if sent}
      <!-- At the top of the column the form just left, where the eye already is, not floating in the
           middle of a blank half. -->
      <div bind:this={successElement} tabindex="-1" style="align-self: start;">
        <Callout variant="success" title="Message sent">
          Thanks. We have your message and will reply soon.
        </Callout>
      </div>
    {:else}
      <Form onSubmit={handleSubmit}>
        {#snippet children({ submitting })}
          <Grid
            columns="repeat(auto-fit, minmax(min(11rem, 100%), 1fr))"
            gap="var(--cinder-space-4)"
          >
            <Input
              id="{prefix}-first-name"
              name="firstName"
              bind:value={firstName}
              label="First name"
              required
              leading={none}
              trailing={none}
            />
            <Input
              id="{prefix}-last-name"
              name="lastName"
              bind:value={lastName}
              label="Last name"
              required
              leading={none}
              trailing={none}
            />
          </Grid>
          <Input
            id="{prefix}-email"
            name="email"
            bind:value={email}
            type="email"
            label="Work email"
            required
            leading={none}
            trailing={none}
          />
          <PhoneInput id="{prefix}-phone" name="phone" bind:value={phone} label="Phone" />
          <Textarea
            id="{prefix}-message"
            name="message"
            label="How can we help?"
            rows={5}
            required
          />
          <Stack gap="var(--cinder-space-1)">
            <Checkbox
              id="{prefix}-consent"
              name="consent"
              label="I agree to be contacted about my enquiry"
            />
            <p style="margin: 0;">Read our <Link href="/privacy">privacy policy</Link>.</p>
          </Stack>
          <Button type="submit" variant="primary" disabled={submitting}>Send message</Button>
        {/snippet}
      </Form>
    {/if}
    <ContactMethods headingLevel={3} {items} />
  </Grid>
</Section>
