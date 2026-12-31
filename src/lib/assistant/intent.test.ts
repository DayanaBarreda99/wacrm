import { describe, expect, it } from "vitest";

import { asksIfBot, asksPrice, declines, saysGoodbye, wantsVisit, yesOrNo } from "./intent";

describe("wanting a visit", () => {
  it.each([
    "quiero una cita", "Agendar visita", "quiero verla", "quiero conocerla", "¿cuándo puedo ir?",
    "separar una hora", "quiero ajendar", "kiero una sita", "agendr vicita", "quiero agendar una bisita",
    "quiero conoserla", "qiero verla", "me gustaría visitarla", "puedo ir mañana?", "cuando podria pasar a ver",
    "reservar un horario", "quisiera ver la casa", "me interesa una visita", "separame una hora porfa",
    "cita", "VISITA", "podemos coordinar un dia?", "cuando la puedo ver en persona", "agéndame una cita",
    "se puede visitar?", "quiero viistarla", "quiero ver el depa", "necesito una cita xfa", "q dia puedo ir",
  ])("yes: %s", (text) => expect(wantsVisit(text)).toBe(true));

  it.each([
    "¿tiene vista al parque?", "busco una casita", "quiero ver casas", "quiero el pdf", "no quiero visitarla",
    "no me interesa", "quiero cancelar mi visita", "ya tengo cita", "casa de 3 dormitorios", "gracias", "hola",
    "quiero separar la casa", "necesita cochera", "cuánto cuesta", "quiero ver el precio", "Ana Quispe",
    "Vicente Cisneros", "sábado a las 10", "¿tiene agua caliente?", "¿puedo pagar en cuotas?", "está muy visto",
  ])("no: %s", (text) => expect(wantsVisit(text)).toBe(false));

  it("leaves 'quiero ver la casa' to the menu", () => {
    expect(wantsVisit("quiero ver la casa", { explicit: true })).toBe(false);
    expect(wantsVisit("quiero agendar para la casa", { explicit: true })).toBe(true);
  });
});

describe("asking the price", () => {
  it.each([
    "¿Cuánto cuesta?", "precio", "presio porfavor", "cuanto vale la casa", "a cuánto está", "quanto cuesta",
    "que precio tiene?", "cuánto es", "¿cuánto?", "cual es el precio de la casa", "cuanto sale", "cuanto questa",
  ])("yes: %s", (text) => expect(asksPrice(text)).toBe(true));

  it.each([
    "¿cuánto cuesta el mantenimiento?", "¿cuánto es la inicial?", "¿me hacen descuento en el precio?",
    "¿cuántos cuartos tiene?", "¿cuánto mide?", "¿la visita tiene costo?", "¿último precio?", "¿cuándo puedo ir?",
  ])("no: %s", (text) => expect(asksPrice(text)).toBe(false));
});

describe("asking whether it is a bot", () => {
  it.each([
    "¿eres un bot?", "eres una persona?", "¿eres humano?", "¿estoy hablando con una persona real?",
    "esto es un robot?", "eres una IA", "¿bot o persona?", "hablo con una máquina?", "¿es un bot?", "eres real?",
  ])("yes: %s", (text) => expect(asksIfBot(text)).toBe(true));

  it.each([
    "quiero hablar con una persona", "es para una persona", "Ana Quispe", "la casa es real?", "somos 3 personas",
  ])("no: %s", (text) => expect(asksIfBot(text)).toBe(false));
});

describe("leaving", () => {
  it.each(["gracias", "no, nos vemos", "luego", "Muchas gracias, hasta luego", "chau 👋", "👋", "lo voy a pensar", "ok gracias por la información", "no por ahora, gracias"])(
    "goodbye: %s", (text) => expect(saysGoodbye(text)).toBe(true));

  it.each(["gracias, ¿cuánto cuesta?", "nos vemos el sábado a las 10", "después de las 5", "luego del almuerzo", "sí", "ok", "buenas noches", "hola", "no", "mañana", "quiero verla más tarde"])(
    "not goodbye: %s", (text) => expect(saysGoodbye(text)).toBe(false));

  it.each(["no", "ya no quiero", "no quiero", "no me interesa", "no quiero dar mi dni", "prefiero no dar mi DNI", "no deseo la visita", "cancelar", "no quiero ir", "quiero cancelar la visita"])(
    "declines: %s", (text) => expect(declines(text)).toBe(true));

  it.each(["no tengo", "no sé", "no quiero esa hora", "no puedo el sábado", "no tengo mi dni a la mano", "sí", "no quiero esa casa, muéstrame otra"])(
    "does not decline: %s", (text) => expect(declines(text)).toBe(false));
});

it("reads a plain yes or no", () => {
  for (const yes of ["sí", "Sí, me gusta", "claro que sí", "me encanta", "perfecto"]) expect(yesOrNo(yes)).toBe("yes");
  for (const no of ["no", "no me gusta", "no gracias"]) expect(yesOrNo(no)).toBe("no");
  for (const other of ["sí pero tengo una duda", "no sé", "tal vez"]) expect(yesOrNo(other)).toBeNull();
});
