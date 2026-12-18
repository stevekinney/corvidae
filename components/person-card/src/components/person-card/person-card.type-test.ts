/**
 * Compile-time regression tests for PersonCardProps.
 * svelte-check processes this file; tsc does not.
 */
import type { FooterSocialLink } from '@lostgradient/footer/components/footer/footer.types.ts';
import type { PersonCardProps } from './person-card.types.ts';

declare const footerLinks: FooterSocialLink[];

// links takes a FooterSocialLink[] as is.
const linksAccepted: PersonCardProps = { name: 'Ada Quill', links: footerLinks };

// @ts-expect-error - name is required
const nameRequired: PersonCardProps = { role: 'Founder' };

// @ts-expect-error - media accepts only avatar or portrait
const mediaRejected: PersonCardProps = { name: 'Ada Quill', media: 'banner' };

void linksAccepted;
void nameRequired;
void mediaRejected;
