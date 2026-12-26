/** Who is looking. */
export interface Account {
  id: string;
  name: string;
}

// These two accounts and a cookie stand in for sign-in. Put your own sign-in here before you sell.
export const accounts: [Account, Account] = [
  { id: 'account-1', name: 'Ada' },
  { id: 'account-2', name: 'Grace' },
];

/** The account the cookie names, or `null` for a visitor who has not picked one. */
export function signedIn(cookie: string | undefined): Account | null {
  return accounts.find((account) => account.id === cookie) ?? null;
}
