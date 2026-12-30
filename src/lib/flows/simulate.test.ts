import { describe, expect, it, vi } from "vitest";

import type { SideAnswer } from "@/lib/ai/side-question";
import { extractDni, maskDni } from "@/lib/assistant/dni";
import { DEFAULT_ASSISTANT_SETTINGS } from "@/lib/assistant/settings";
import type { Property } from "@/lib/properties";
import { CONSENT_TEXT } from "./alonzo-template";
import { simulateTurn, type SimulationState } from "./simulate";
import { getFlowTemplate } from "./templates";

vi.mock("./admin-client", () => ({
  supabaseAdmin: () => {
    throw new Error("the test chat must not touch the database");
  },
}));

const T = getFlowTemplate("alonzo")!;
const house = {
  id: "h", kind: "house", name: "Casa de prueba", price: 1000, currency: "PEN",
  photo_url: "/h.jpg", pdf_url: "/h.pdf", status: "available",
} as Property;

function chat(answer: () => SideAnswer = () => ({ kind: "off" }), properties = [house]) {
  let state: SimulationState | null = null;
  let options: { id: string; title: string }[] = [];
  const turn = async (message: Parameters<typeof simulateTurn>[0]["message"]) => {
    const result = await simulateTurn({
      flow: { entry_node_id: T.entry_node_id!, fallback_policy: T.fallback_policy },
      nodes: T.nodes as never, properties, settings: DEFAULT_ASSISTANT_SETTINGS, state, message,
      answer: async () => answer(),
    });
    // The browser keeps the state between turns.
    state = JSON.parse(JSON.stringify(result.state));
    const last = result.messages.at(-1);
    options = last?.kind === "buttons" ? last.options : [];
    return { ...result, text: result.messages.map((m) => (m.kind === "media" ? m.link : m.text)).join("\n") };
  };
  return {
    say: (text: string) => {
      const dni = extractDni(text);
      return turn({ kind: "text", text: maskDni(text), ...(dni ? { dni } : {}), meta_message_id: "t" });
    },
    tap: (title: string) => {
      const option = options.find((o) => o.title === title)!;
      return turn({ kind: "interactive_reply", reply_id: option.id, reply_title: title, meta_message_id: "t" });
    },
  };
}

describe("test chat", () => {
  it("walks the whole visit request, touching nothing", async () => {
    const c = chat();
    expect((await c.say("hola")).text).toContain("Mi nombre es Alonzo");
    // A single listing: no menu.
    const shown = await c.say("Ana Quispe");
    expect(shown.events).toEqual(["record"]);
    expect(shown.text).toContain("/h.pdf");
    const consent = await c.tap("Agendar visita");
    expect(consent.text).toBe(CONSENT_TEXT);
    expect((await c.tap("Sí, acepto")).events).toEqual(["consent"]);
    expect((await c.say("1234567")).text).toContain("8 dígitos");
    const dni = await c.say("40302010");
    expect(dni.events).toEqual(["dni"]);
    expect(JSON.stringify(dni)).not.toContain("40302010");
    expect((await c.say("sábado a las 10")).text).toContain("••••2010");
    const end = await c.tap("Sí, enviar");
    expect(end.events).toEqual(["visit", "ended"]);
    expect(end.text).toContain("te confirmará");
    expect((await c.say("hola")).text).toContain("Hola de nuevo, Ana Quispe");
  });

  it("answers a loose question and repeats the step", async () => {
    const c = chat(() => ({ kind: "answer", text: "Sí, tiene cochera." }));
    await c.say("hola");
    await c.say("Ana");
    const r = await c.say("¿tiene cochera?");
    expect(r.events).toEqual(["ai"]);
    expect(r.text).toBe("Sí, tiene cochera.");
    expect((await c.tap("Agendar visita")).text).toBe(CONSENT_TEXT);
  });

  it("hands over when the AI can't answer, then stays quiet", async () => {
    const c = chat(() => ({ kind: "handoff" }));
    await c.say("hola");
    const r = await c.say("¿aceptan mascotas?");
    expect(r.events).toEqual(["handoff"]);
    expect(r.text).toBe(DEFAULT_ASSISTANT_SETTINGS.handoff_text);
    expect(await c.say("hola")).toMatchObject({ messages: [], events: ["paused"] });
  });

  it("notes a request for a person even where any words are an answer", async () => {
    const c = chat(undefined, []);
    await c.say("hola");
    await c.say("Ana");
    await c.say("casa con patio");
    expect((await c.say("quiero hablar con un asesor")).events).toEqual(["handoff"]);
  });

  it("matches the live bot on price, honesty and typed bookings", async () => {
    const c = chat();
    await c.say("hola");
    expect((await c.say("¿eres un bot?")).text).toContain("no una persona");
    expect((await c.say("Ana")).text).not.toMatch(/precio/i);
    expect((await c.say("presio?")).text).toBe("El precio de Casa de prueba es S/ 1,000.");
    const again = await c.say("mmm");
    expect(again.text).not.toContain("¿Encaja");
    expect((await c.say("kiero una sita")).text).toBe(CONSENT_TEXT);
  });
});
