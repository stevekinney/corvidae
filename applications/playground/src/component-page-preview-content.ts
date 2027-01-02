/**
 * The content each live preview is mounted with, written by hand.
 *
 * A generated preview needs a value for every required prop. It once invented the ones it did not
 * have (a prop's own name, the component's name, "Label one"), so a reader opening JsonEditor saw
 * the word "value" underlined as invalid JSON, and Select opened on nothing. Nothing is invented
 * now: a component with a required prop that is not written here shows its authored example
 * instead, and `buildPlaygroundModel` names the props it was missing.
 *
 * Write what a real page would hold. Optional props belong here too when the component draws
 * nothing, or nothing worth looking at, without them.
 */

/** Hand-written content for one component's live preview. */
export type PreviewContent = {
  /** Props to mount with, by name. A primitive seeds its control; anything else is supplied. */
  props?: Readonly<Record<string, unknown>>;
  /** The text the `children` control starts with. */
  children?: string;
};

/** A flat inline SVG, so a seeded image needs no asset or network. */
function solidImage(hex: string): string {
  return (
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='200'%3E" +
    `%3Crect width='320' height='200' fill='%23${hex}'/%3E%3C/svg%3E`
  );
}

function checkoutCapture(button: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='480' height='300'><rect width='480' height='300' fill='#fff'/><rect width='480' height='42' fill='#f1f3f9'/><text x='24' y='27' font-family='sans-serif' font-size='16' fill='#20283a'>Checkout</text><text x='24' y='76' font-family='sans-serif' font-size='14' fill='#20283a'>Payment details</text><text x='24' y='105' font-family='sans-serif' font-size='12' fill='#475569'>Card number</text><rect x='24' y='114' width='432' height='38' rx='6' fill='#fff' stroke='#94a3b8'/><text x='36' y='138' font-family='sans-serif' font-size='13' fill='#64748b'>1234 1234 1234 1234</text><text x='24' y='180' font-family='sans-serif' font-size='12' fill='#475569'>Name on card</text><rect x='24' y='190' width='432' height='38' rx='6' fill='#fff' stroke='#94a3b8'/><rect x='24' y='244' width='432' height='38' rx='6' fill='${button}'/><text x='240' y='268' text-anchor='middle' font-family='sans-serif' font-size='13' fill='#fff'>Pay $48.00</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** An invented wordmark as an inline SVG, so a seeded logo needs no asset or network. */
function wordmark(name: string): string {
  const width = name.length * 17 + 12;
  const markup = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='40' viewBox='0 0 ${width} 40'><text x='${width / 2}' y='28' text-anchor='middle' font-family='Georgia,serif' font-size='24' font-weight='700' fill='#7b8494'>${name}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(markup)}`;
}

const MONTHLY_VISITS = [
  { x: 'Jan', y: 420 },
  { x: 'Feb', y: 510 },
  { x: 'Mar', y: 480 },
  { x: 'Apr', y: 640 },
  { x: 'May', y: 720 },
  { x: 'Jun', y: 810 },
];

const MONTHLY_SIGNUPS = [
  { x: 'Jan', y: 180 },
  { x: 'Feb', y: 210 },
  { x: 'Mar', y: 260 },
  { x: 'Apr', y: 240 },
  { x: 'May', y: 330 },
  { x: 'Jun', y: 390 },
];

const VISITS_AND_SIGNUPS = {
  label: 'Visits and sign-ups',
  series: [
    { id: 'visits', label: 'Visits', data: MONTHLY_VISITS },
    { id: 'signups', label: 'Sign-ups', data: MONTHLY_SIGNUPS },
  ],
};

const PRIORITIES = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];

const PEOPLE = [
  { value: 'ada', label: 'Ada Quill' },
  { value: 'grace', label: 'Grace Holloway' },
  { value: 'linus', label: 'Linus Marsh' },
  { value: 'margaret', label: 'Margaret Voss' },
];

const PREVIEW_CONTENT: Readonly<Record<string, PreviewContent>> = {
  'app-bar': { props: { title: 'Reservations' } },
  'attempts-indicator': { props: { made: 2, allowed: 5 } },
  'area-chart': { props: VISITS_AND_SIGNUPS },
  avatar: { props: { name: 'Ada Quill' } },
  'avatar-group': {
    props: {
      avatars: [
        { id: 'ada', name: 'Ada Quill' },
        { id: 'grace', name: 'Grace Holloway' },
        { id: 'linus', name: 'Linus Marsh' },
      ],
      label: 'People on this project',
    },
  },
  badge: { children: 'Beta' },
  banner: { children: 'Deploys are paused while the database moves. They start again at 6 pm.' },
  breadcrumbs: {
    props: {
      items: [
        { label: 'Home', href: '#home' },
        { label: 'Projects', href: '#projects' },
        { label: 'Harborline', href: '#harborline' },
        { label: 'Settings' },
      ],
    },
  },
  button: { children: 'Save changes' },
  checkbox: { props: { label: 'Accept the terms' } },
  'code-block': {
    props: {
      code: "const response = await fetch('/api/projects');\nconst projects = await response.json();",
      language: 'typescript',
    },
  },
  'code-location': { props: { file: 'src/routes/projects.ts', line: 42 } },
  'color-field': { props: { 'aria-label': 'Brand color', value: '#4537c9' } },
  'color-picker': { props: { label: 'Brand color', labelVisible: true, value: '#4537c9' } },
  'color-swatch-picker': {
    props: {
      label: 'Accent color',
      labelVisible: true,
      value: '#3b82f6',
      colors: [
        { color: '#ef4444', name: 'Red' },
        { color: '#f97316', name: 'Orange' },
        { color: '#eab308', name: 'Yellow' },
        { color: '#22c55e', name: 'Green' },
        { color: '#3b82f6', name: 'Blue' },
        { color: '#8b5cf6', name: 'Violet' },
      ],
    },
  },
  combobox: { props: { label: 'Assignee', placeholder: 'Find a person', options: PEOPLE } },
  'copy-button': { props: { value: 'bun add @lostgradient/cinder' } },
  'copyable-value': { props: { value: 'run_8f2c41d9' } },
  'date-picker': { props: { label: 'Start date' } },
  'date-range-field': { props: { label: 'Reporting period' } },
  'description-list': {
    props: {
      items: [
        { term: 'Status', definition: 'Active' },
        { term: 'Owner', definition: 'Ada Quill' },
        { term: 'Region', definition: 'Frankfurt' },
        { term: 'Created', definition: '4 November 2026' },
      ],
    },
  },
  'diff-statistics': { props: { added: 48, removed: 12, modified: 3 } },
  'donut-chart': {
    props: {
      label: 'Storage by kind',
      data: [
        { id: 'images', label: 'Images', value: 46 },
        { id: 'video', label: 'Video', value: 31 },
        { id: 'documents', label: 'Documents', value: 15 },
        { id: 'other', label: 'Other', value: 8 },
      ],
    },
  },
  'empty-state': {
    props: {
      title: 'No projects yet',
      description: 'A project holds the people, files and deadlines for one piece of work.',
    },
  },
  'error-state': {
    props: {
      title: 'The report didn’t load',
      description: 'The server took too long to answer.',
      remediation: 'Try again in a minute.',
    },
  },
  'file-upload': { props: { 'aria-label': 'Attachments' } },
  'inline-loading': { props: { status: 'active', description: 'Saving your changes' } },
  input: { props: { label: 'Email address', placeholder: 'name@example.com' } },
  label: { props: { for: 'email' } },
  'json-editor': {
    props: {
      label: 'Request payload',
      value: '{\n  "region": "us-west-2",\n  "dryRun": true\n}',
    },
  },
  kbd: { children: 'Esc' },
  'key-facts': {
    props: {
      label: 'Details',
      labelsVisible: true,
      items: [
        { label: 'Kind', value: 'Cocktail bar' },
        { label: 'Neighborhood', value: 'LoDo' },
        { label: 'Price', value: '$$' },
      ],
    },
  },
  'key-value-editor': {
    props: {
      label: 'Server settings',
      entries: [
        { id: 'host', key: 'HOST', value: 'localhost' },
        { id: 'port', key: 'PORT', value: '3000' },
      ],
    },
  },
  knob: { props: { label: 'Volume', value: 64 } },
  'line-chart': { props: VISITS_AND_SIGNUPS },
  'map-legend': {
    props: {
      label: 'Map key',
      items: [
        { state: 'live', label: 'Happy hour now' },
        { state: 'idle', label: 'Starts later' },
        { state: 'selected', label: 'Selected' },
        { state: 'cluster', label: 'Several places' },
      ],
    },
  },
  'map-marker': { props: { label: '8 pm', name: 'Larimer Taproom, happy hour starts 8 pm' } },
  'mapping-range': {
    props: { start: 20, end: 80, maximum: 100, label: 'Filter cutoff', unit: '%' },
  },
  markdown: {
    props: {
      content:
        '## Release notes\n\nEvery deploy now ships **behind a switch**, so a bad one is one click from gone.\n\n- Turn a release off without a rollback\n- See who turned it on, and when',
    },
  },
  'matrix-chart': {
    props: {
      label: 'Predicted and actual animals',
      xField: 'predicted',
      yField: 'actual',
      valueField: 'count',
      legendLabel: 'Count',
      rowHeader: 'Actual',
      data: [
        { actual: 'Cat', predicted: 'Cat', count: 50 },
        { actual: 'Cat', predicted: 'Dog', count: 5 },
        { actual: 'Cat', predicted: 'Bird', count: 2 },
        { actual: 'Dog', predicted: 'Cat', count: 3 },
        { actual: 'Dog', predicted: 'Dog', count: 42 },
        { actual: 'Dog', predicted: 'Bird', count: 1 },
        { actual: 'Bird', predicted: 'Cat', count: 4 },
        { actual: 'Bird', predicted: 'Dog', count: 2 },
        { actual: 'Bird', predicted: 'Bird', count: 38 },
      ],
    },
  },
  meter: { props: { ariaLabel: 'Storage used', value: 62, max: 100 } },
  'multi-select': {
    props: {
      label: 'Notify',
      placeholder: 'Choose people',
      items: PEOPLE.map(({ value, label }) => ({ id: value, label })),
    },
  },
  'number-input': { props: { label: 'Quantity', value: 3 } },
  'page-header': {
    props: { title: 'Projects', description: 'Everything your team is working on.' },
  },
  pagination: { props: { totalPages: 12, currentPage: 3 } },
  'parameter-field': { props: { label: 'Request timeout', base: 30, unit: 'seconds' } },
  // This, `session-list` and `sign-in-form` draw no passkey, session or method without content.
  'passkey-list': {
    props: {
      passkeys: [
        {
          id: 'laptop',
          name: 'Work laptop',
          synced: true,
          authenticatorId: 'authenticator',
          createdAt: '2026-01-05T17:00:00Z',
          lastUsedAt: '2026-03-02T17:00:00Z',
        },
      ],
      waysIn: [
        { kind: 'passkey', id: 'laptop', label: 'Work laptop' },
        { kind: 'email', id: 'address', label: 'ada@example.com' },
      ],
      removeAction: '#remove',
    },
  },
  'payload-inspector': {
    props: {
      label: 'Webhook payload',
      value: {
        event: 'invoice.paid',
        amount: 4200,
        currency: 'USD',
        customer: { name: 'Harborline', plan: 'Team' },
      },
    },
  },
  'person-card': {
    props: {
      name: 'Ada Quill',
      role: 'Founder',
      bio: 'Spent ten years running release engineering before starting the company.',
    },
  },
  'phone-input': { props: { id: 'playground-phone-input', label: 'Phone number' } },
  'pin-input': { props: { id: 'playground-pin-input', label: 'Verification code' } },
  'policy-lock': {
    props: {
      label: 'Retention policy',
      reason: 'Managed by your organization',
      reasonVisible: true,
    },
  },
  'pricing-card': {
    props: {
      name: 'Team',
      price: '$29',
      period: '/month',
      description: 'For a team that ships every week.',
      features: ['Unlimited projects', 'Custom domains', 'Audit log for 90 days'],
      callToActionLabel: 'Start a free trial',
      href: '#start',
    },
  },
  progress: { props: { ariaLabel: 'Upload progress', value: 64 } },
  'qr-code': { props: { value: 'https://cinder.website', label: 'Link to cinder.website' } },
  'quota-meter': { props: { label: 'API calls this month', used: 7200, limit: 10000 } },
  'radar-chart': {
    props: {
      label: 'Team scorecard',
      max: 100,
      axes: [
        { id: 'speed', label: 'Speed' },
        { id: 'reliability', label: 'Reliability' },
        { id: 'comfort', label: 'Comfort' },
        { id: 'safety', label: 'Safety' },
        { id: 'efficiency', label: 'Efficiency' },
      ],
      series: [
        {
          id: 'platform',
          label: 'Platform',
          values: { speed: 72, reliability: 88, comfort: 64, safety: 92, efficiency: 58 },
        },
      ],
    },
  },
  rating: { props: { id: 'playground-rating', label: 'Rate your stay', value: 4 } },
  'relative-time': { props: { date: '2026-11-04T09:00:00Z' } },
  'ring-chart': {
    props: {
      label: 'Activity today',
      max: 100,
      series: [
        { id: 'move', label: 'Move', value: 78 },
        { id: 'exercise', label: 'Exercise', value: 54 },
        { id: 'stand', label: 'Stand', value: 91 },
      ],
    },
  },
  'search-field': { props: { 'aria-label': 'Search projects', placeholder: 'Search projects' } },
  'secret-value-field': {
    props: {
      label: 'API key',
      value: 'key_a1b2c3d4e5f6g7h8i9j0k1l2',
      prefix: 'key_',
      suffix: 'k1l2',
    },
  },
  section: {
    props: {
      title: 'Built for a small team',
      description: 'Everything a project needs, without a week of setup.',
    },
    children: 'Invite people by email, give each of them a role, and start with one shared board.',
  },
  'section-heading': {
    props: { title: 'Members', description: 'People who can open this project.' },
  },
  select: { props: { label: 'Priority', placeholder: 'Choose a priority', options: PRIORITIES } },
  'session-list': {
    props: {
      sessions: [
        {
          id: 'here',
          method: 'passkey',
          label: 'Firefox on Linux',
          place: 'Denver',
          lastActiveAt: '2026-03-02T17:00:00Z',
          current: true,
        },
        {
          id: 'phone',
          method: 'oauth',
          provider: 'https://github.com',
          providerLabel: 'GitHub',
          label: 'Safari on iPhone',
          lastActiveAt: '2026-02-27T09:30:00Z',
          current: false,
        },
      ],
      endAction: '#end',
    },
  },
  'share-card': {
    props: {
      title: 'Invite a teammate',
      description: 'Anyone with this link can join the project until you turn it off.',
      value: 'example.com/i/k7m2',
    },
  },
  'shortcut-field': { props: { label: 'Open command palette', value: ['Control', 'K'] } },
  'shortcut-hint': {
    props: { keys: ['Meta', 'Shift', 'P'] },
    children: 'Open the command palette',
  },
  'sign-in-form': {
    props: {
      methods: [
        {
          kind: 'email',
          startAction: '#email',
          verifyAction: '#verify',
          restartAction: '#restart',
        },
        { kind: 'passkey', optionsAction: '#options', verifyAction: '#passkey' },
        { kind: 'oauth', name: 'github', label: 'GitHub', href: '#github' },
        { kind: 'recovery', action: '#recovery' },
      ],
      attempt: { purpose: 'sign-in', step: 'start' },
    },
  },
  skeleton: { props: { lines: 3 } },
  slider: { props: { label: 'Brightness', value: 60 } },
  'status-dot': { props: { connectionState: 'connected' } },
  sparkbar: { props: { label: 'Disk used', value: 68, max: 100, trailing: '68%' } },
  'spectrum-chart': {
    props: {
      label: 'Loudness by frequency',
      bins: [
        { label: '60 Hz', value: 0.42 },
        { label: '125 Hz', value: 0.68 },
        { label: '250 Hz', value: 0.81 },
        { label: '500 Hz', value: 0.74 },
        { label: '1 kHz', value: 0.59 },
        { label: '2 kHz', value: 0.47 },
        { label: '4 kHz', value: 0.33 },
        { label: '8 kHz', value: 0.18 },
      ],
    },
  },
  statistic: { props: { label: 'Monthly revenue', value: '$48,200' } },
  steps: {
    props: {
      label: 'Set up your account',
      currentStep: 1,
      steps: [
        { id: 'account', label: 'Account', description: 'Your name and email' },
        { id: 'plan', label: 'Plan', description: 'What you need' },
        { id: 'payment', label: 'Payment', description: 'How you’ll pay' },
      ],
    },
  },
  'tag-input': {
    props: { 'aria-label': 'Tags', placeholder: 'Add a tag', value: ['Design', 'Research'] },
  },
  'terminal-output': {
    props: { value: '$ bun run build\nbundled 214 modules in 1.8 s\nwrote dist/index.js' },
  },
  textarea: { props: { label: 'Description', placeholder: 'What should people know?' } },
  'time-field': { props: { label: 'Start time' } },
  timeline: {
    props: {
      label: 'Incident timeline',
      entries: [
        {
          id: 'passed',
          datetime: '2026-05-23T13:00:00Z',
          timestamp: '8:00 AM',
          title: 'Health check passed',
          tone: 'success',
        },
        {
          id: 'warning',
          datetime: '2026-05-23T13:05:00Z',
          timestamp: '8:05 AM',
          title: 'Capacity warning',
          tone: 'warning',
        },
        {
          id: 'rollback',
          datetime: '2026-05-23T13:12:00Z',
          timestamp: '8:12 AM',
          title: 'Rollback triggered',
          tone: 'error',
        },
      ],
    },
  },
  toggle: { props: { label: 'Email me about new comments' } },
  tooltip: { props: { text: 'Copies the link to this page' } },
  'transfer-curve': { props: { start: 20, end: 80, maximum: 100, label: 'Velocity curve' } },
  'transfer-list': {
    props: {
      label: 'Permissions',
      value: ['read'],
      items: [
        { id: 'read', label: 'Read' },
        { id: 'write', label: 'Write' },
        { id: 'deploy', label: 'Deploy' },
      ],
    },
  },
  waveform: {
    props: {
      label: 'Voice note',
      data: Array.from({ length: 64 }, (_unused, index) =>
        Number((Math.sin(index / 3) * Math.cos(index / 11)).toFixed(2)),
      ),
    },
  },
  'week-schedule': {
    props: {
      label: 'Happy hour',
      days: [
        { day: 'Mon', start: '2:00 pm', end: '8:00 pm', description: 'Half-price wells' },
        { day: 'Tue', start: '2:00 pm', end: '8:00 pm', description: 'Tacos', today: true },
        { day: 'Wed', start: '4:00 pm', end: '7:00 pm', description: 'Draft pints' },
        { day: 'Thu', closed: true },
      ],
    },
  },

  'markdown-field': {
    props: {
      label: 'Notes',
    },
  },

  'audio-player': {
    props: {
      src: '/media/briefing.mp3',
      label: 'Morning briefing',
    },
  },

  'video-player': {
    props: {
      src: '/media/intro.mp4',
      label: 'Product introduction',
      poster: '/media/intro.jpg',
    },
  },

  'video-thumbnail': {
    props: {
      src: '/media/intro.mp4',
      label: 'Product introduction',
    },
  },

  'bar-chart': {
    props: {
      label: 'Revenue by month',
      // The category key must name a property that actually exists on each datum.
      categoryKey: 'month',
      data: [
        { month: 'January', revenue: 42 },
        { month: 'February', revenue: 58 },
        { month: 'March', revenue: 73 },
      ],
      series: [{ id: 'revenue', label: 'Revenue', valueKey: 'revenue' }],
    },
  },
  // A closing section titled "Title" reads as a broken page, not an ask.
  'call-to-action': {
    props: {
      title: 'Ready to ship on Friday?',
      description: 'Start a project in a minute. Every release ships behind a switch.',
    },
  },
  // A pill reading "badge message" reads as a placeholder, not an announcement.
  'badge-group': {
    props: {
      badge: 'New',
      message: 'We just shipped audit logs',
    },
  },

  'pricing-comparison': {
    props: {
      caption: 'Feature comparison of the Starter and Team plans',
      tiers: [
        { id: 'starter', name: 'Starter', price: '$0', period: '/month' },
        { id: 'team', name: 'Team', price: '$29', period: '/month', featured: true },
      ],
      groups: [
        {
          id: 'core',
          label: 'Core',
          features: [
            { id: 'projects', label: 'Projects', values: { starter: '3', team: 'Unlimited' } },
            { id: 'domains', label: 'Custom domains', values: { starter: false, team: true } },
          ],
        },
      ],
    },
  },
  // A prompt reading "reason" and "planName", with nothing to press, offers no upgrade.
  'upgrade-prompt': {
    props: {
      title: 'Exports are a Pro feature',
      reason: 'Download every record as a spreadsheet.',
      planName: 'Pro',
      price: '$29 / month',
      href: '#pricing',
    },
  },
  // A hero titled "Hero" with no description reads as a broken page, not a headline.
  hero: {
    props: {
      title: 'Deploys you can take back',
      description: 'Every release ships behind a switch, so a bad one is one click from gone.',
    },
  },
  // A testimonial quoting the word "quote" reads as a broken page, not a customer.
  testimonial: {
    props: {
      quote: 'We moved forty services onto it in a quarter and never once paged the platform team.',
      author: { name: 'Priya Raman', role: 'Head of Platform, Northwind' },
    },
  },
  // A post card titled "ArticleCard" reads as a broken blog, not a post.
  'article-card': {
    props: {
      title: 'Shipping a design system in a week',
      excerpt: 'What we cut, what we kept, and the three decisions that made the rest easy.',
    },
  },
  // An article titled "ArticleHeader" reads as a broken page, not an article.
  'article-header': {
    props: {
      title: 'Shipping a design system in a week',
      description: 'What we cut, what we kept, and the three decisions that made the rest easy.',
    },
  },

  image: {
    props: {
      // An inline SVG data URI rather than a remote placeholder service: the docs
      // site ships no image assets, and the examples already use this pattern
      // (see `examples/carousel/basic.example.svelte`) precisely to avoid a
      // third-party network dependency that breaks offline dev and snapshots.
      src:
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='600' height='338' viewBox='0 0 600 338'%3E" +
        "%3Crect width='600' height='338' fill='%23f1f5f9'/%3E%3Cpath d='M0 260 150 120l100 90 90-70 260 198H0Z' fill='%230f172a'/%3E" +
        "%3Ccircle cx='455' cy='92' r='34' fill='%230f172a'/%3E%3C/svg%3E",
      alt: 'An illustration of mountains beneath a sun',
      width: 600,
      height: 338,
      size: 'large',
    },
  },

  'source-diff-viewer': {
    props: {
      // Deliberately a Markdown diff, not a code diff: no braces, quotes,
      // ampersands, or angle brackets, so it survives every attribute-escaping
      // path unchanged.
      patch: [
        'diff --git a/README.md b/README.md',
        '--- a/README.md',
        '+++ b/README.md',
        '@@ -1,3 +1,3 @@',
        ' # Cinder',
        '-A component library.',
        '+A Svelte component library for building fast UIs.',
        ' Read the docs to get started.',
      ].join('\n'),
    },
  },

  'data-table': {
    props: {
      columns: [
        { key: 'name', label: 'Name', rowHeader: true },
        { key: 'role', label: 'Role' },
      ],
      rows: [
        { id: 'ada', name: 'Ada Lovelace', role: 'Engineer' },
        { id: 'grace', name: 'Grace Hopper', role: 'Admiral' },
      ],
    },
  },
  'image-compare': {
    props: {
      before: {
        src: checkoutCapture('#1b2433'),
        alt: 'Checkout form with a dark payment button',
        label: 'Before',
      },
      after: {
        src: checkoutCapture('#4537c9'),
        alt: 'Checkout form with a violet payment button',
        label: 'After',
      },
    },
  },

  'keyboard-shortcuts': {
    props: {
      groups: [
        {
          label: 'General',
          shortcuts: [{ action: 'Open command palette', keys: ['Meta', 'K'] }],
        },
      ],
    },
  },

  faq: {
    props: {
      items: [
        {
          id: 'trial',
          question: 'Is there a free trial?',
          answer: 'Yes. Every plan starts with a 14-day trial and needs no card.',
        },
        {
          id: 'cancel',
          question: 'Can I cancel at any time?',
          answer:
            'Yes. Cancel from your account settings and you keep access to the end of the period.',
        },
      ],
    },
  },

  'feature-list': {
    props: {
      items: [
        {
          id: 'deploy',
          title: 'Push to deploy',
          description: 'Every merge to main ships behind a switch you can flip back.',
        },
        {
          id: 'preview',
          title: 'Preview every branch',
          description: 'Each pull request gets its own URL with its own data.',
        },
      ],
    },
  },
  // An icon is a component, which a seed cannot carry, so the methods draw without their tiles.
  'logo-cloud': {
    props: {
      logos: ['Quillmark', 'Harborline', 'Fernwood', 'Brightloop', 'Tallyhouse'].map((name) => ({
        id: name.toLowerCase(),
        src: wordmark(name),
        alt: name,
      })),
    },
  },
};

/** The hand-written content for a component, or `undefined` when it has none. */
export function previewContentFor(kebabName: string): PreviewContent | undefined {
  return Object.hasOwn(PREVIEW_CONTENT, kebabName) ? PREVIEW_CONTENT[kebabName] : undefined;
}
