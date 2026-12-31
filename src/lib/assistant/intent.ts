/**
 * What a customer means, however they write it. Words are compared by how
 * they sound in Spanish and with one typing slip allowed.
 */

import { looksLikeQuestion, normalizeText } from "./text-match";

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

/** Whole phrases, longest first, as `fold` spells them. */
const phrases = (list: string) =>
  new RegExp(
    `(^| )(${list.split("|").map(fold).sort((a, b) => b.length - a.length).join("|")})(?= |$)`,
    "g",
  );
/** Whether a text is made of `core` phrases and small talk, and nothing else. */
function onlySays(text: string, core: RegExp, filler: RegExp): boolean {
  const words = fold(text);
  const rest = words.replace(core, " ").replace(/ +/g, " ").trim();
  return rest !== words && rest.replace(filler, " ").trim() === "";
}

const YES = phrases(
  "si|sip|sii|claro|claro que si|ya|ok|oki|okis|okey|okay|dale|va|vale|listo|bueno|perfecto|excelente|genial|conforme|correcto|" +
    "de acuerdo|estoy de acuerdo|esta bien|todo bien|todo correcto|asi es|por supuesto|como no|no hay problema|sin problema|" +
    "acepto|si quiero|encaja|adelante|confirmo|confirmado|envialo|enviala|envia|me gusta|me encanta|me interesa",
);
const YES_FILLER = phrases("quiero|por favor|porfa|porfavor|gracias|muchas gracias|mucho|muy bien|pues|que|todo");
const NO = phrases("no|no mucho|no encaja|no me gusta|no me encanta|no me interesa|no me convence|nada");
const NO_FILLER = phrases("mucho|claro|que|pues|ok|bueno|ya|la verdad|creo|por favor|gracias");

export function yesOrNo(text: string): "yes" | "no" | null {
  if (/^[\s\u{1F44D}\u{1F44C}\u{2705}\u{1F64C}\u{1F3FB}-\u{1F3FF}\u{FE0F}]+$/u.test(text) && text.trim()) return "yes";
  if (onlySays(text, YES, YES_FILLER)) return "yes";
  return onlySays(text, NO, NO_FILLER) ? "no" : null;
}

const BYE = phrases(
  "gracias|muchas gracias|mil gracias|no gracias|nos vemos|hasta luego|hasta pronto|hasta manana|chau|chao|chaucito|adios|bye|" +
    "luego|despues|mas tarde|mas adelante|otro dia|en otro momento|otro momento|para otra ocasion|ahora no|por ahora no|" +
    "no por ahora|por el momento no|todavia no|aun no|ya no|mejor no|lo pensare|lo voy a pensar|voy a pensarlo|dejame pensarlo|" +
    "yo te aviso|te aviso|te escribo|les escribo|yo les aviso|les aviso|cuidate|cuidense",
);
const BYE_FILLER = phrases(
  "no|ok|okey|ya|si|claro|bueno|listo|perfecto|genial|esta bien|vale|dale|pues|entonces|mejor|igual|igualmente|todo|por todo|" +
    "por la informacion|por la info|por tu ayuda|por su ayuda|por tu tiempo|muy amable|que tengas|que tenga|un|una|lindo|linda|buen dia|" +
    "bonito dia|dia|buenos dias|buenas tardes|buenas noches|buena noche|buena tarde|te|les|yo|lo|quiero|me interesa|por ahora|a ti|a usted|amigo|amiga",
);

/** "no, nos vemos", "gracias", "luego te aviso"… and nothing else in the message. */
export function saysGoodbye(text: string): boolean {
  return /^[\s\u{1F44B}\u{1F3FB}-\u{1F3FF}]+$/u.test(text) && text.trim() ? true : onlySays(text, BYE, BYE_FILLER);
}

const DECLINES = new RegExp(
  "^(no )?(ya |mejor |entonses |grasias )*(no (me |la |lo |te |les |los |se )*(kiero|deseo|interesa|gustaria|voy a|doy)" +
    "( (ir|visitar|visitarla|visitarlo|verla|verlo|nada|mas|nada mas|ajendar|ajendarla|kontinuar|segir|enviarla|enviar nada))?" +
    "( ((la|una|ninguna) )?(visita|sita))?( ?(dar|darte|darles|dejar|pasar)?( el| mi)? (dni|dokumento))?|" +
    "prefiero no( (dar|darte|darlo|desirlo|ir|visitarla)( mi dni| el dni)?)?|(kiero )?(kanselar|kansela|kanselalo|anular)( (la|mi) (visita|sita|solisitud))?)" +
    "( grasias| por aora| todavia)*$",
);

/** Turning the visit down: "no", "ya no quiero", "no quiero dar mi DNI"… */
export function declines(text: string): boolean {
  return yesOrNo(text) === "no" || DECLINES.test(fold(text));
}

const HOME = "(kasa|depa|dpto|departamento|propiedad|inmueble|visita|sita|oferta)";
const LOST = new RegExp(
  `\\bno (me|nos) (konvense|interesa(?! (la|el|los|las|ke|si|un|una) (?!${HOME}\\b)))\\b` +
    "|\\bya no (me |nos |la |lo )*(kiero|keremos|vusko|vuskamos|nesesito|nesesitamos|interesa|est(oy|amos) (vuskando|interesad[oa]s?))\\b" +
    "|\\bno estoy interesad[oa]\\b|\\b(kanselar|kansela|kanselo|kanselen|anular|anula)\\b.*\\b(visita|sita|solisitud)\\b|^(kiero )?(kanselar|kansela)$",
);
const SETTLED =
  /\bya (kompre|kompramos|enkontre|enkontramos|alkile|alkilamos|konsegui|konseguimos|tengo (kasa|depa|departamento|otr[oa]))\b/;
/** Turning down one thing while still after another. */
const STILL =
  /\b(pero|sino|prefiero|otr[oa]s?|kamviar|reprogramar|mejor (la|el|un|una|ver))\b|\b(kiero|interesa)\b.*\b(kiero|interesa)\b/;

/** "Ya no me interesa", "ya compré otra", "cancela la visita": not a plain "no" or a goodbye. */
export function losesInterest(text: string): boolean {
  if (looksLikeQuestion(text)) return false;
  const words = fold(text);
  return SETTLED.test(words) || (LOST.test(words) && !STILL.test(words));
}

/** Their own words, when they say more than that they aren't interested. */
export function lossReason(text: string): string | null {
  const words = fold(text);
  const more = words.replace(LOST, " ").replace(BYE, " ").split(" ").filter((w) => w.length > 2);
  return SETTLED.test(words) || more.length >= 2 ? text.trim().slice(0, 300) : null;
}
