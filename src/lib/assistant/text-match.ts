export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const QUESTION_START =
  /^(cuanto|cuantos|cuantas|cuanta|como|donde|que|cual|cuales|por que|quien|aceptan|tienen|tiene|hay|puedo|se puede|es posible|incluye)\b/;

export function looksLikeQuestion(text: string): boolean {
  return /[?¿]/.test(text) || QUESTION_START.test(normalizeText(text));
}

const SCHEDULE =
  /\d|\b(hoy|manana|pasado|lunes|martes|miercoles|jueves|viernes|sabado|domingo|mediodia|tarde|noche)\b/;

/** "¿Puede ser el sábado a las 4?" answers "when?", it doesn't ask. */
export function mentionsSchedule(text: string): boolean {
  return SCHEDULE.test(normalizeText(text));
}

/** Typed text that means one of the options: the full title, or its first words ("sí"). */
export function matchTypedOption<T extends { title: string }>(text: string, options: T[]): T | null {
  const typed = normalizeText(text);
  if (!typed) return null;
  const titles = options.map((option) => ({ option, title: normalizeText(option.title) }));
  const exact = titles.find((o) => o.title === typed);
  if (exact) return exact.option;
  const partial = titles.filter((o) => o.title.startsWith(`${typed} `));
  return partial.length === 1 ? partial[0].option : null;
}

/** "Hola, me llamo Ana Quispe." → "Ana Quispe" */
export function cleanName(text: string): string {
  return text
    .trim()
    .replace(/^(hola|buenas|buenos d[ií]as|buenas tardes|buenas noches)[\s,.!]+/i, "")
    .replace(/^(me llamo|mi nombre es|soy)\s+/i, "")
    .replace(/[\s.,!]+$/, "")
    .slice(0, 80);
}

const NOT_A_NAME =
  /\b(hola|buenas|quiero|busco|necesito|casa|casas|departamento|depa|precio|precios|info|informacion|visita|ok|si|no|gracias)\b/;

export function isPlausibleName(name: string): boolean {
  return (
    /^[\p{L}][\p{L}\s.'’-]+$/u.test(name) &&
    name.split(/\s+/).length <= 6 &&
    !looksLikeQuestion(name) &&
    !NOT_A_NAME.test(normalizeText(name))
  );
}

const PERSON = "(asesor|asesora|humano|agente|vendedor|vendedora)";
const WANTS_HUMAN = new RegExp(
  `^${PERSON}$` +
    `|\\b(quiero|necesito|prefiero|pasame|puedo|quisiera)\\b.*\\b${PERSON}\\b` +
    `|\\b(hablar|conversar|comunicarme|comunicame|contactar)\\b.*\\b(${PERSON}|persona|alguien)\\b`,
);

export function wantsHuman(text: string): boolean {
  return WANTS_HUMAN.test(normalizeText(text));
}
