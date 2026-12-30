import { describe, expect, it } from "vitest";

import type { Property } from "@/lib/properties";
import { maskDni } from "./dni";
import { asksPrice } from "./intent";
import { knownAnswer } from "./known-answers";

const property = {
  id: "h", kind: "house", name: "Casa X", price: 1, currency: "PEN", photo_url: "/a", pdf_url: "/b", status: "available",
  features:
    "3 pisos\n5 habitaciones (incluye la de servicio)\nPiscina temperada\nConexión para terma y tanque de agua\nResidencial privada",
} as Property;
const faqs = [
  { question: "¿Se paga alcabala?", answer: "Sí, se paga alcabala." },
  { question: "¿Aceptan mascotas grandes?", answer: "No." },
];
const ask = (text: string, featuresToo = true) => knownAnswer(text, { faqs, properties: [property], featuresToo });

describe("known answers", () => {
  it.each(["¿Se paga alcabala?", "hay que pagar alcabala", "¿y la alcavala?", "¿se paga el impuesto de alcabala?"])(
    "alcabala: %s",
    (text) => expect(ask(text)).toBe("Sí, se paga alcabala."),
  );

  it.each([
    ["¿tiene piscina?", "piscina temperada"],
    ["tiene terma", "conexión para terma y tanque de agua"],
    ["¿cuenta con tanque de agua?", "conexión para terma y tanque de agua"],
    ["¿está en una residencial privada?", "residencial privada"],
    ["¿está en condominio?", "residencial privada"],
    ["¿cuántos dormitorios tiene?", "5 habitaciones (incluye la de servicio)"],
    ["¿cuántos pisos tiene?", "3 pisos"],
  ])("features: %s", (text, line) => expect(ask(text)).toBe(`En la información de Casa X figura: ${line}.`));

  it.each([
    "¿cuánto es la alcabala?", "¿quién paga la alcabala?", "¿la alcabala la paga el vendedor?", "¿aceptan mascotas?",
    "¿tiene cochera?", "¿tiene agua caliente?", "¿hay agua?", "¿tiene terma y cochera?", "¿dónde queda?",
    "¿cuántas piscinas tiene?", "¿el departamento tiene piscina?", "sí", "gracias", "¿es segura la zona?",
  ])("says nothing about: %s", (text) => expect(ask(text)).toBeNull());

  it("leaves a description of what they want alone", () => {
    expect(ask("¿tienen casas con piscina?", false)).toBeNull();
  });

  it("doesn't take the alcabala for the price", () => {
    expect(asksPrice("¿cuánto es la alcabala?")).toBe(false);
  });
});

describe("masking while the DNI is asked for", () => {
  it.each([
    ["40302010 10 de enero 3pm", "••••2010 10 de enero 3pm"],
    ["40302010 15-01-2027 10:00", "••••2010 15-01-2027 10:00"],
    ["15 de enero 2027 10am, 40302010", "15 de enero 2027 10am, ••••2010"],
    ["15/01/2027 10:00", "15/01/2027 10:00"],
    ["4030201 sábado", "•••• sábado"],
    ["403020101", "••••"],
    ["40-30-2010 1", "••••"],
    ["403 02 01", "••••"],
  ])("%s", (text, masked) => expect(maskDni(text, { awaitingDni: true })).toBe(masked));
});
