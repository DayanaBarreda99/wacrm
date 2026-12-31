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

describe("the flat", () => {
  const flat = {
    ...property, id: "f", kind: "apartment", name: "Departamento en Los Cerezos", zone: "Los Cerezos",
    features:
      "Mantenimiento: S/ 250\nCon vigilancia\nSe aceptan mascotas\n12 años de antigüedad\n" +
      "Inscrito en Registros Públicos y sin cargas\nSe puede comprar con crédito hipotecario",
  } as Property;
  const both = (text: string, currentId?: string) =>
    knownAnswer(text, { faqs, properties: [property, flat], currentId });

  it.each([
    ["¿cuánto es el mantenimiento?", "S/ 250"],
    ["¿cuánto cuesta el mantenimiento?", "S/ 250"],
    ["¿tiene vigilancia?", "con vigilancia"],
    ["¿hay seguridad?", "con vigilancia"],
    ["¿aceptan mascotas?", "se aceptan mascotas"],
    ["¿puedo tener perro?", "se aceptan mascotas"],
    ["¿permiten mascotas?", "se aceptan mascotas"],
    ["¿qué antigüedad tiene?", "12 años de antigüedad"],
    ["¿cuántos años tiene?", "12 años de antigüedad"],
    ["¿está inscrita en registros públicos?", "sin cargas"],
    ["¿tiene cargas?", "sin cargas"],
    ["¿se puede con crédito hipotecario?", "crédito hipotecario"],
    ["se puede comprar con credito", "crédito hipotecario"],
  ])("%s", (text, part) => expect(both(text, "f")).toContain(part));

  it("uses the listing that is named, and never lends its facts to the other", () => {
    expect(both("¿el departamento acepta mascotas?")).toContain("se aceptan mascotas");
    expect(both("¿en Los Cerezos hay vigilancia?", "h")).toContain("con vigilancia");
    expect(both("¿aceptan mascotas?", "h")).toBeNull();
    expect(both("¿cuánto es el mantenimiento?", "h")).toBeNull();
    expect(both("¿aceptan mascotas?")).toBeNull();
  });

  it("counts the service room apart", () => {
    const real = { ...flat, bedrooms: 3, features: "2 dormitorios con closet\nDormitorio principal con walk-in closet\nDormitorio de servicio" };
    for (const q of ["¿cuántos dormitorios tiene?", "¿cuántas habitaciones son?", "cuantos cuartos tiene"]) {
      expect(knownAnswer(q, { faqs, properties: [real] })).toMatch(/figura: 3 dormitorios más 1 de servicio\.$/);
    }
  });

  it("doesn't mention the bathrooms nobody confirmed", () => {
    expect(both("¿cuántos baños tiene?", "f")).toBeNull();
  });
});

describe("the house", () => {
  const house = {
    ...property,
    features:
      "5 habitaciones (incluye la de servicio)\nAlcabala: la paga el comprador; es 3% sobre el valor que excede 10 UIT\n" +
      "Cochera propia para 2 autos adentro; afuera pueden entrar 2 o más\nSe puede comprar con crédito hipotecario\n" +
      "La separación o inicial depende de cada cliente y su banco\nInscrita en Registros Públicos\nCon vigilancia",
    bathrooms: 6,
  } as Property;
  const about = (text: string) => knownAnswer(text, { faqs, properties: [house] });

  it.each([
    ["¿quién paga la alcabala?", "la paga el comprador"],
    ["¿cuánto es la alcabala?", "3%"],
    ["¿la alcabala la paga el comprador?", "la paga el comprador"],
    ["¿se paga alcabala?", "Sí, se paga alcabala."],
    ["¿tiene cochera?", "2 autos"],
    ["¿cuántos carros entran en la cochera?", "2 autos"],
    ["¿para cuántos autos es el garaje?", "2 autos"],
    ["¿cuánto es la cuota inicial?", "depende de cada cliente"],
    ["¿con cuánto se separa?", "depende de cada cliente"],
    ["¿está inscrita en registros públicos?", "inscrita"],
    ["¿tiene vigilancia?", "con vigilancia"],
    ["¿se puede con crédito hipotecario?", "crédito hipotecario"],
    ["¿cuántos baños tiene?", "6 baños"],
    ["¿cuántas habitaciones tiene?", "5 habitaciones"],
  ])("%s", (text, part) => expect(about(text)).toContain(part));

  it("tells only the part that was asked", () => {
    expect(about("¿quién paga la alcabala?")).toMatch(/alcabala: la paga el comprador\.$/);
    expect(about("¿cuánto es la alcabala?")).toMatch(/alcabala: es 3% sobre el valor que excede 10 UIT\.$/);
  });

  it.each(["¿cuánto cuesta la cochera?", "¿quién vigila?", "¿tiene cargas?", "¿la alcabala la paga el vendedor?"])(
    "doesn't stretch what is written: %s",
    (text) => expect(about(text)).toBeNull(),
  );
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
