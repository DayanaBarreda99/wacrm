/**
 * Peruvian ID numbers (DNI): exactly eight digits.
 *
 * The rule across the app: the full number exists only in the raw webhook
 * payload (in memory) and encrypted in `contact_dni`. Everything stored,
 * shown, logged or sent to the AI goes through `maskDni` first.
 */

const DOTS = "••••";
/** Eight digits, together or grouped 12.345.678 / 12 345 678 / 12-345-678. */
const DNI_PATTERN = 
  /(?<!\d|\d\.)\d{8}(?!\d)|(?<!\d|\d[.\s-])\d{2}([.\s-])\d{3}\1\d{3}(?!\d|[.\s-]\d)/g;
/** While we wait for a DNI, a mistyped one is just as private. */
const LONG_NUMBER_PATTERN = /\d(?:[\s.-]?\d){4,}/g;

export function maskedDni(last4: string): string {
  return `${DOTS}${last4}`;
}

export function isValidDni(value: string): boolean {
  return /^\d{8}$/.test(value);
}

/** The one DNI in a text, digits only; `null` when there is none or several. */
export function extractDni(text: string | null | undefined): string | null {
  if (!text) return null;
  const found = new Set([...text.matchAll(DNI_PATTERN)].map((m) => m[0].replace(/\D/g, "")));
  return found.size === 1 ? [...found][0] : null;
}

export function maskDni(text: string, opts: { awaitingDni?: boolean } = {}): string {
  const masked = text.replace(DNI_PATTERN, (hit) => maskedDni(hit.replace(/\D/g, "").slice(-4)));
  return opts.awaitingDni ? masked.replace(LONG_NUMBER_PATTERN, DOTS) : masked;
}

/** Cheap pre-check: could this text hold an ID number at all? */
export function hasLongNumber(text: string | null | undefined): boolean {
  return !!text && text.search(LONG_NUMBER_PATTERN) !== -1;
}
