// Card-bill patterns adapted from Penny (https://github.com/Sergey-Bar/Penny, MIT,
// src/server/lib/transfers.ts). Changed: each pattern now names the card issuer, so the bill can
// be booked as a transfer to that issuer's card account instead of a plain "transfer" kind.

export type CardIssuer = "isracard" | "cal" | "max" | "diners" | "other";

const ISSUER_PATTERNS: ReadonlyArray<[CardIssuer, RegExp]> = [
  ["isracard", /ישראכרט/i],
  ["isracard", /ישרא[\s־-]?כארד/i],
  ["isracard", /אמקס/i],
  ["isracard", /אמריקן\s*אקספרס/i],
  ["isracard", /\bISRACARD\b/i],
  ["isracard", /\bAMEX\b/i],
  ["isracard", /\bAMERICAN\s+EXPRESS\b/i],
  // Match כאל / כ.א.ל / כ א ל / כ-א-ל (Israeli abbreviation for Cal credit).
  ["cal", /כ[\s.\-־]?א[\s.\-־]?ל/i],
  ["cal", /\bCAL\b/i],
  ["max", /מקס[\s־-]*איט/i],
  ["max", /(^|\s)מקס(\s|$)/],
  ["max", /לאומי[\s־-]*קארד/i],
  // Leumi's debit card is issued by Max: each charge also appears in Max's statement as an
  // immediate charge (חיוב עסקות מיידי), so it is a card payment like a monthly bill.
  ["max", /לאומי[\s־-]*דביט/i],
  ["max", /\bMAX\b/i],
  ["diners", /דיינרס/i],
  ["diners", /\bDINERS\b/i],
  ["other", /ויזה/i],
  ["other", /מקסימום/i],
  ["other", /מאסטרקארד/i],
  ["other", /תשלום\s*אשראי/i],
  ["other", /כרטיס\s*אשראי/i],
  ["other", /חיוב\s*כרטיס/i],
  ["other", /חיוב\s*לכרטיס/i],
  ["other", /\bVISA\b/i],
  ["other", /\bMASTERCARD\b/i],
];

/** The card issuer a bank line pays, or null when the line is not a card bill. */
export function cardBillIssuer(description: string): CardIssuer | null {
  const normalized = description.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  for (const [issuer, pattern] of ISSUER_PATTERNS) if (pattern.test(normalized)) return issuer;
  return null;
}
