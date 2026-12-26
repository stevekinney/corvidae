import { error, type RequestEvent } from '@lostgradient/velveteen/server';

// Stands in for a drawing somebody saved.
const DRAWING = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
  <circle cx="5" cy="5" r="4" />
</svg>
`;

export async function GET({ locals: { account, billing } }: RequestEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // This is what keeps the drawing from a locked account. A page that leaves out the link does not.
  // A real drawing must also belong to the account asking: `has` only says that it may export.
  if (!account || !(await billing.has(account.id, 'export'))) error(403, 'Exporting is not open.');
  return new Response(DRAWING, {
    headers: {
      'content-type': 'image/svg+xml',
      'content-disposition': 'attachment; filename="drawing.svg"',
      // Never kept, so that what was open yesterday is asked about again today.
      'cache-control': 'private, no-store',
    },
  });
}
