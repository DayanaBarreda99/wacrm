/**
 * What a customer means, however they write it. Words are compared by how
 * they sound in Spanish and with one typing slip allowed.
 */

import { normalizeText } from "./text-match";

/** "ajendar", "vicita", "kiero", "quanto" → one spelling per sound. */
export function fold(text: string): string {
  return normalizeText(text)
    .replace(/(.)\1+/g, "$1")
    .replace(/qu(?=[ei])/g, "k")
    .replace(/qu?/g, "ku")
    .replace(/kuu/g, "ku")
    .replace(/c(?=[ei])/g, "s")
    .replace(/c(?!h)/g, "k")
    .replace(/z/g, "s")
    .replace(/b/g, "v")
    .replace(/g(?=[ei])/g, "j")
    .replace(/(^|\s)h/g, "$1");
}

// Spelled as `fold` leaves them.
const VOCABULARY = [
  "ajendar", "ajendo", "ajenda", "visita", "visitas", "visitar", "visitarla", "visitarlo",
  "separar", "reservar", "koordinar", "programar", "kiero", "kisiera", "puedo", "podria", "kuando",
  "konoser", "konoserla", "konoserlo", "verla", "verlo", "presio", "kosto", "kuanto", "kuesta",
];
/** Real words one letter away from the ones above. */
const NOT_TYPOS = new Set([
  "vista", "vistas", "visto", "kuenta", "kuentan", "puesto", "pueda", "kuantos", "kuanta", "kuantas",
  "kuarto", "separado", "perla", "kosta", "verlas", "verlos", "verano", "verde", "piso", "kinto", "kuadro",
]);

export function oneSlipApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const [restA, restB] = [a.slice(i), b.slice(i)];
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    // Two letters swapped.
    (restA.length > 1 && restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  );
}

function canonical(text: string): string {
  return fold(text)
    .split(" ")
    .map((word) => {
      if (word.length < 4 || VOCABULARY.includes(word) || NOT_TYPOS.has(word)) return word;
      const close = VOCABULARY.filter((v) => v.length > 4 && oneSlipApart(word, v));
      return close.length > 0 ? close[0] : word;
    })
    .join(" ");
}

const NOT_NOW =
  /\b(no|tampoko) (me |la |lo |te )*(kiero|kisiera|deseo|puedo|podria|nesesito|gustaria|interesa|voy)\b|\b(kanselar|kansela|kancelar|anular)\b|\bya (tengo|ajende|separe|reserve)\b|\bsin sita\b/;
const BOOKING =
  /\b(ajendar\w*|ajendo|ajenda|ajendemos|visita|visitas|visitar|visitarla|visitarlo|sita|sitas)\b|\b(separar\w*|separame|reservar\w*|koordinar|programar|apartar)\b.*\b(ora|orario|dia|fecha|turno|espasio)\b/;
const WISH =
  "(kiero|kisiera|keria|deseo|gustaria|enkantaria|puedo|podria|podriamos|podemos|puede|kuando|ke dia|ke ora|nesesito|vamos|interesa)";
const SEEING = new RegExp(
  `\\b${WISH}\\b.*\\b(verla|verlo|konoser|konoserla|konoserlo|ir|pasar|aserkarme|en persona` +
    `|ver (la|el|esa|ese|esta|este) (kasa|departamento|depa|dpto|propiedad|inmueble))\\b`,
);

/**
 * "Quiero una cita", "quiero verla", "¿cuándo puedo ir?"… With `explicit`,
 * only booking words count: at "which one do you want to see?", "quiero ver
 * la casa" is just the answer.
 */
export function wantsVisit(text: string, { explicit = false } = {}): boolean {
  const words = canonical(text);
  if (NOT_NOW.test(words)) return false;
  return BOOKING.test(words) || (!explicit && SEEING.test(words));
}

const PRICE =
  /\b(presio|presios|kosto|kostaria)\b|\b(kuanto|a kuanto|en kuanto)( \w+)? (kuesta|vale|sale|es|esta|piden|pide|seria|kostaria|kovran)\b|\bkual es (el|su) valor\b|^(y )?kuanto$/;
/** About some other amount, or haggling: not a request for the listed price. */
const OTHER_AMOUNT =
  /\b(alkavala|impuesto|impuestos|gasto|gastos|notari\w*|mantenimiento|kuota|kuotas|inisial|separasion|alkiler|kochera|arvitrios|predial|visita|visitas|sita|sitas|reveja\w*|deskuento\w*|negosi\w*|ultimo|menos|mejor presio|vaja\w*|metro|m2)\b/;

export function asksPrice(text: string): boolean {
  const words = canonical(text);
  return PRICE.test(words) && !OTHER_AMOUNT.test(words);
}

const MACHINE = "(vot|chatvot|rovot|makina|ia|intelijensia artifisial|programa|kontestadora)";
const PERSON = "(persona|umano|umana|ser umano|real|alguien real)";
const IS_IT_A_BOT = new RegExp(
  `\\b(eres|sos|es usted|usted es|avlo kon|avlando kon|eskrivo kon|chateando kon|konversando kon)\\b.*\\b(${MACHINE}|${PERSON}|asistente virtual|automatiko)\\b` +
    `|\\bes(to es)? (un |una )?(${MACHINE}|persona real|respuesta automatika|automatiko)\\b` +
    `|^(un |una )?(${MACHINE}|persona) o (un |una )?(${MACHINE}|persona)$`,
);

export function asksIfBot(text: string): boolean {
  return IS_IT_A_BOT.test(fold(text));
}

const YES =
  /^(si|klaro|ok|okey|dale|perfekto|exelente|exselente|me (gusta|enkanta|interesa)( mucho)?|enkaja|jenial)( (si|klaro|ke si|kiero|me (gusta|enkanta|interesa)( mucho)?|enkaja|por favor|grasias|mucho))*$/;
const NO = /^(no|no grasias|no mucho|no enkaja|no me (gusta|enkanta|interesa|konvense)( mucho)?)$/;

export function yesOrNo(text: string): "yes" | "no" | null {
  const words = fold(text);
  return YES.test(words) ? "yes" : NO.test(words) ? "no" : null;
}
