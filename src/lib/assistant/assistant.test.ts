import { describe, expect, it } from "vitest";

import type { Property } from "@/lib/properties";
import { buildPropertyMenu, matchAd, matchPropertyReply, propertyKnowledge, propertySummary } from "./offers";
import { DEFAULT_ASSISTANT_SETTINGS, handoffMessage, isOpen, parseAssistantSettings } from "./settings";
import { cleanName, isPlausibleName, looksLikeQuestion, matchTypedOption, mentionsSchedule, wantsHuman } from "./text-match";

function property(overrides: Partial<Property> = {}): Property {
  return {
    id: "p-house", account_id: "a", name: "Casa de prueba", kind: "house", zone: "Zona Uno",
    price: 1000, currency: "PEN", area_m2: 120, bedrooms: 3, bathrooms: 1, features: "Sala\nCocina",
    photo_url: "/api/media/x.jpg", pdf_url: "/api/media/x.pdf", status: "available",
    created_at: "", updated_at: "", ...overrides,
  };
}
const HOUSE = property();
const FLAT = property({ id: "p-flat", name: "Depa de prueba", kind: "apartment", zone: "Zona Dos" });

describe("offers", () => {
  it("offers Casa / Departamento buttons for one of each", () => {
    const menu = buildPropertyMenu([HOUSE, FLAT]);
    expect(menu.kind).toBe("buttons");
    expect(menu.options.map((o) => o.title)).toEqual(["Casa", "Departamento", "Busco otra cosa"]);
  });

  it("switches to a list within WhatsApp's limits when there are more", () => {
    const many = Array.from({ length: 15 }, (_, i) => property({ id: `p${i}`, name: `Casa número ${i} con un nombre largo` }));
    const menu = buildPropertyMenu(many);
    expect(menu.kind).toBe("list");
    expect(menu.options.length).toBeLessThanOrEqual(10);
    for (const o of menu.options) {
      expect(o.title.length).toBeLessThanOrEqual(24);
      expect((o.description ?? "").length).toBeLessThanOrEqual(72);
    }
  });

  it.each([
    [{ id: "prop:p-flat" }, "p-flat"],
    [{ id: "prop:gone" }, null],
    [{ text: "el depa por favor" }, "p-flat"],
    [{ text: "CASA" }, "p-house"],
    [{ text: "zona dos" }, "p-flat"],
    [{ text: "casa o departamento" }, null],
    [{ text: "busco otra cosa" }, "other"],
    [{ text: "xyz" }, null],
  ])("understands %o", (reply, expected) => {
    const hit = matchPropertyReply(reply, [HOUSE, FLAT]);
    expect(typeof hit === "string" || hit === null ? hit : hit.id).toBe(expected);
  });

  it("recognises the ad only when it is unmistakable", () => {
    expect(matchAd({ headline: "Hermoso departamento" }, [HOUSE, FLAT])?.id).toBe("p-flat");
    expect(matchAd({ headline: "Casas y departamentos" }, [HOUSE, FLAT])).toBeNull();
    expect(matchAd(null, [HOUSE, FLAT])).toBeNull();
  });

  it("keeps the caption within the limit and never shows or invents a price", () => {
    const menu = buildPropertyMenu([HOUSE, FLAT, property({ id: "x", name: "Otra" })]);
    const long = property({ features: Array(200).fill("Una línea cualquiera").join("\n") });
    expect(propertySummary(long).length).toBeLessThanOrEqual(1024);
    expect(propertySummary(HOUSE)).toContain("1 baño");
    expect(propertySummary(HOUSE)).not.toMatch(/precio|1,000/i);
    expect(JSON.stringify(menu)).not.toContain("1,000");
    expect(propertyKnowledge([property({ price: null })])[0]).toContain("SIN DEFINIR");
  });
});

describe("the summary the client gets", () => {
  const conditions = [
    "Mantenimiento: S/ 250", "Con vigilancia", "Se aceptan mascotas", "12 años de antigüedad", "Conexión para terma y tanque de agua",
    "Inscrito en Registros Públicos y sin cargas", "Se puede comprar con crédito hipotecario",
    "Alcabala: la paga el comprador; es 3% sobre el valor que excede 10 UIT",
    "Cochera propia para 2 autos adentro; afuera pueden entrar 2 o más", "La separación o inicial depende de cada cliente y su banco",
  ];
  const features = ["3 pisos", "Sala con balcón", "Piscina temperada", "Jardín y amplia terraza con parrilla", "Lavandería"];

  it("shows what the property is like and leaves the rest for when they ask", () => {
    const summary = propertySummary(property({ features: [...conditions, ...features].join("\n") }));
    for (const line of features) expect(summary).toContain(`• ${line}`);
    for (const line of conditions) expect(summary).not.toContain(line);
    expect(summary).toContain("120 m² · 3 dormitorios · 1 baño");
  });
});

describe("text matching", () => {
  it("matches typed answers to options", () => {
    const options = [{ title: "Sí, acepto" }, { title: "Hablar con un asesor" }];
    expect(matchTypedOption("si", options)).toBe(options[0]);
    expect(matchTypedOption("SÍ ACEPTO", options)).toBe(options[0]);
    expect(matchTypedOption("no", options)).toBeNull();
    expect(matchTypedOption("sin duda", options)).toBeNull();
  });

  it("cleans and checks names", () => {
    expect(cleanName("Hola, me llamo Ana Quispe.")).toBe("Ana Quispe");
    expect(isPlausibleName("María José Núñez")).toBe(true);
    for (const bad of ["hola", "¿cuánto cuesta?", "quiero una casa", "123"]) {
      expect(isPlausibleName(cleanName(bad))).toBe(false);
    }
  });

  it("tells questions, schedules and requests for a person apart", () => {
    expect(looksLikeQuestion("cuanto cuesta")).toBe(true);
    expect(looksLikeQuestion("casa de 3 cuartos")).toBe(false);
    expect(mentionsSchedule("¿puede ser el sábado?")).toBe(true);
    expect(mentionsSchedule("no sé")).toBe(false);
    for (const yes of ["quiero hablar con un asesor", "asesor", "puedo hablar con una persona"]) {
      expect(wantsHuman(yes)).toBe(true);
    }
    for (const no of ["casa para 3 personas", "necesito un depa para una persona", "sí"]) {
      expect(wantsHuman(no)).toBe(false);
    }
  });
});

describe("settings", () => {
  const nine = { open: "09:00", close: "18:00" };
  const hours = [null, nine, nine, nine, nine, nine, null];

  it("uses Lima time", () => {
    // Monday 2027-01-04, 09:00 in Lima is 14:00 UTC.
    expect(isOpen(hours, new Date("2027-01-04T13:59:00Z"))).toBe(false);
    expect(isOpen(hours, new Date("2027-01-04T14:00:00Z"))).toBe(true);
    expect(isOpen(hours, new Date("2027-01-04T23:00:00Z"))).toBe(false);
    // Tuesday 02:00 UTC is still Monday night in Lima.
    expect(isOpen(hours, new Date("2027-01-03T18:00:00Z"))).toBe(false);
    expect(isOpen(null)).toBe(true);
    const settings = { ...DEFAULT_ASSISTANT_SETTINGS, hours };
    expect(handoffMessage(settings, new Date("2027-01-03T18:00:00Z"))).toBe(settings.after_hours_text);
  });

  it("validates what the panel sends", () => {
    const ok = parseAssistantSettings({
      ...DEFAULT_ASSISTANT_SETTINGS, hours,
      faqs: [{ question: " ¿Dónde? ", answer: "Aquí" }, { question: "", answer: "" }],
    });
    expect(ok).toMatchObject({ ok: true, settings: { faqs: [{ question: "¿Dónde?", answer: "Aquí" }] } });
    const bad = (patch: object) => parseAssistantSettings({ ...DEFAULT_ASSISTANT_SETTINGS, ...patch });
    expect(bad({ assistant_name: " " })).toEqual({ ok: false, error: "name" });
    expect(bad({ handoff_text: "" })).toEqual({ ok: false, error: "text" });
    expect(bad({ faqs: [{ question: "x", answer: "" }] })).toEqual({ ok: false, error: "faqs" });
    expect(bad({ hours: Array(7).fill({ open: "18:00", close: "09:00" }) })).toEqual({ ok: false, error: "hours" });
    expect(bad({ hours: [null] })).toEqual({ ok: false, error: "hours" });
    expect(parseAssistantSettings(null).ok).toBe(false);
  });
});
