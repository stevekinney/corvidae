/** Address the data sidecar generated for a prerendered document. */
export async function staticPageDataPath(pathname: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(pathname),
  );
  return `/_page-data/${new Uint8Array(digest).toHex()}.txt`;
}
