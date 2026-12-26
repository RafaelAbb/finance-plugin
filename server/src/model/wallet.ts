/**
 * Payments through a wallet app (Bit, PayBox): each one goes to a different person, so one row's
 * category says nothing about the next. Such rows are edited one at a time; no payee rule is learned
 * or set for them.
 */
// Latin names, also right after a one-letter Hebrew prefix ("העברה בBIT").
const WALLET_WORD = /(^|[^\p{L}\p{N}])[בלו]?(bit|paybox|pay box)($|[^\p{L}\p{N}])/iu;
// Hebrew: "ביט" as a word, also with a one-letter prefix (בביט, לביט) or after a hyphen; never inside
// another word (דביט, ביטוח, מוביט). PayBox in Hebrew spellings too.
const WALLET_HE = /(^|[\s\-–_.,:;()"'״׳/])[בלו]?ביט($|[\s\-–_.,:;()"'״׳/])|פייבוקס|פיי בוקס|פיי-בוקס/u;

export function isWalletName(name: string | null | undefined): boolean {
  if (!name) return false;
  return WALLET_WORD.test(name) || WALLET_HE.test(name);
}

/** A row paid through a wallet: its payee names the wallet, or it sits in the wallet's own account. */
export function isWalletPayment(t: { payee?: string | null; account?: string | null; original?: { payee?: string } | null }): boolean {
  return isWalletName(t.original?.payee ?? t.payee) || isWalletName(t.account);
}
