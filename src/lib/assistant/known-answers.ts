/**
 * Questions answered with what the team wrote down, word for word: the
 * frequent questions and the features of the listing. When in doubt it
 * answers nothing, so a near miss never becomes a wrong fact.
 */

import { isPropertyOfferable, type Property } from "@/lib/properties";
import { fold, oneSlipApart } from "./intent";
import { factLines, mentioned } from "./offers";
import type { Faq } from "./settings";
import { looksLikeQuestion, normalizeText } from "./text-match";

const words = (text: string) => fold(text).split(" ").filter(Boolean).map((w) => w.replace(/s$/, ""));
const setOf = (text: string) => new Set(words(text));

/** Say nothing about the subject of a question. */
const FILLER = setOf(
  "a al de del el la los las lo un una unos y o u e en con por para que se si no ya me te le su mi tu es esta este estan son era ser " +
    "hay haber tiene tienen tendra tener cuenta cuentan incluye incluyen viene trae posee casa propiedad inmueble vivienda " +
    "departamento depa dpto hola buenas buenos dias tardes noches gracias porfa porfavor favor xfa saber quisiera quiero queria " +
    "consulta pregunta duda puede pueden puedes podrias decir decirme dime sabes tambien pago paga pagan pagar cobra cobran debe " +
    "puedo acepta aceptan admite admiten permite permiten permitido cuesta cuestan vale sale comprar compra adquirir cuota impuesto ubicada ubicado encuentra queda alguna algun algo esa ese eso ahi alli tema dentro entra entran caben cabe",
);
/** Change what is being asked: "how much is it?" is not "is it paid?". */
const ASKING = setOf("cuanto cuantos cuanta cuantas quien quienes cuando donde como cual cuales porque");
/** Which lines can answer "how much?", "how many?" and "who?". Other question words, none. */
const ANSWERS: [RegExp, RegExp][] = [
  [/^cuant[oa]$/, /S\/\s?\d|%|\bdepende|\baños\b/i],
  [/^cuant[oa]s$/, /\d/],
  [/^quien(es)?$/, /\bpaga/i],
];
/** Too broad to identify a feature by themselves. */
const BROAD = setOf("agua servicio principal acceso espacio incluye amplia diario");
const SAME = new Map(
  [["dormitorio", "habitacion"], ["cuarto", "habitacion"], ["habitaciones", "habitacion"], ["condominio", "residencial"],
   ["bano", "sshh"], ["termas", "terma"], ["calentador", "terma"], ["perro", "mascota"],
   ["perrito", "mascota"], ["gato", "mascota"], ["seguridad", "vigilancia"], ["vigilante", "vigilancia"], ["guardian", "vigilancia"],
   ["hipoteca", "hipotecario"], ["sunarp", "registro"], ["garaje", "cochera"], ["estacionamiento", "cochera"], ["carro", "auto"], ["vehiculo", "auto"],
   ["separa", "separacion"], ["separar", "separacion"]].map(([a, b]) => [words(a)[0], words(b)[0]]),
);

function subject(text: string): string[] {
  return words(text)
    .filter((w) => !FILLER.has(w) && !ASKING.has(w))
    .map((w) => SAME.get(w) ?? w);
}
const asking = (text: string) => words(text).filter((w) => ASKING.has(w));
const has = (list: string[], word: string) =>
  list.some((w) => w === word || (word.length >= 6 && w.length >= 6 && oneSlipApart(w, word)));

function faqAnswer(text: string, faqs: Faq[]): string | null {
  const about = subject(text);
  if (about.length === 0) return null;
  const hits = faqs.filter((faq) => {
    const question = subject(faq.question);
    return (
      question.length > 0 &&
      about.every((w) => has(question, w)) &&
      question.every((w) => has(about, w)) &&
      asking(text).join() === asking(faq.question).join()
    );
  });
  return hits.length === 1 ? hits[0].answer : null;
}

/** "Tax: the buyer pays it; it is 3%": only the part that answers "who?" or "how much?". */
function partAsked(line: string, how: string[]): string {
  const [, topic = "", rest] = /^([^:;]+: )?(.*)$/.exec(line)!;
  const parts = rest.split(/;\s*/);
  const kept = parts.filter((part) => how.every((w) => ANSWERS.some(([asked, answer]) => asked.test(w) && answer.test(part))));
  return how.length > 0 && kept.length > 0 ? topic + kept.join("; ") : line;
}

function featureAnswer(text: string, property: Property): string | null {
  const own = new Set(subject(`${property.name} ${property.zone ?? ""}`));
  const about = subject(text).filter((w) => !own.has(w));
  if (about.length === 0 || about.every((w) => BROAD.has(w))) return null;
  const how = normalizeText(text).split(" ").filter((w) => words(w).some((f) => ASKING.has(f)));
  const lines = factLines(property).filter((line) => {
    const inLine = subject(line);
    return about.every((w) => has(inLine, w)) && how.every((w) => ANSWERS.some(([asked, answer]) => asked.test(w) && answer.test(line)));
  });
  if (lines.length === 0) return null;
  // "How many bedrooms?" wants the total, not each line that has a number.
  const total = lines.find((line) => /^\d+ dormitorios? más /.test(line));
  if (total && how.length > 0 && about.join() === words("habitacion")[0]) lines.splice(0, lines.length, total);
  const listed = lines.map((l) => partAsked(l, how)).map((l) => l.replace(/\.$/, "").replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase()));
  return `En la información de ${property.name} figura: ${listed.join("; ")}.`;
}

export function knownAnswer(
  text: string,
  known: { faqs: Faq[]; properties: Property[]; currentId?: unknown; featuresToo?: boolean },
): string | null {
  if (!looksLikeQuestion(text) && words(text).length > 5) return null;
  const faq = faqAnswer(text, known.faqs);
  if (faq || known.featuresToo === false) return faq;
  const offerable = known.properties.filter(isPropertyOfferable);
  const named = mentioned(text, known.properties);
  if (named) return isPropertyOfferable(named) ? featureAnswer(text, named) : null;
  const property =
    offerable.find((p) => p.id === known.currentId) ?? (offerable.length === 1 ? offerable[0] : null);
  // "¿El departamento tiene terma?" while looking at the house is about another one.
  const other = property?.kind === "house" ? /\b(departamento|depa|dpto)s?\b/i : /\bcasas?\b/i;
  return property && !other.test(text) ? featureAnswer(text, property) : null;
}
