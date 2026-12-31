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

const MASKED_PATTERN = /(••••\d{4})/;
/** A coming date, or a year followed by an hour: "15-01-2027 10:00", "2027 10am". */
const DATE_PATTERN =
  /(?<!\d|\d[\s./-])((?:(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])[./-]20[23]\d(?:\s+\d{1,2})?|20[23]\d\s+\d{1,2}(?=:|\s?[ap]\.?\s?m))(?![\d.-]|\s\d))/i;

/** Applies `change` to what lies between the matches of a one-group pattern. */
function between(text: string, pattern: RegExp, change: (part: string) => string): string {
  return text
    .split(pattern)
    .map((part, i) => (i % 2 ? part : change(part)))
    .join("");
}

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
  if (!opts.awaitingDni) return masked;
  // The number just masked and the date sent along with it stay readable.
  return between(masked, MASKED_PATTERN, (rest) =>
    between(rest, DATE_PATTERN, (part) => part.replace(LONG_NUMBER_PATTERN, DOTS)),
  );
}

/** "mi dni es …": the client says what the number is, wherever the conversation stands. */
export function namesDni(text: string | null | undefined): boolean {
  return !!text && /\b(dni|d\.n\.i\.?|documento( de identidad)?)(?![a-z])/i.test(text);
}

/** What is left of a masked message once the number and its introduction are gone. */
export function withoutDni(masked: string): string {
  return masked
    .replace(/\b(y )?(((este|ese) es|aqu[ií] (est[aá]|va|tienes)|te (paso|dejo|env[ií]o)) )?((mi|el|n[uú]mero( de)?|nro\.?( de)?) )*(dni|d\.n\.i\.?|documento( de identidad)?)(?![a-z])( (n[uú]mero|nro\.?))?( es)?( el)?\s*[:=]?/gi, " ")
    .replace(/((^|[\s,])es\s+)?•+\d*/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:-]*((y|es)\b[\s,.;:-]*)*/i, "")
    .replace(/([\s,;:-]+|\s+y)+$/i, "")
    .trim();
}

/** Cheap pre-check: could this text hold an ID number at all? */
export function hasLongNumber(text: string | null | undefined): boolean {
  return !!text && text.search(LONG_NUMBER_PATTERN) !== -1;
}
