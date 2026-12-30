import type { SupabaseClient } from "@supabase/supabase-js";

export interface Faq {
  question: string;
  answer: string;
}

export interface DayHours {
  open: string;
  close: string;
}

/** Sunday first, like `Date#getDay`. `null` for a closed day. */
export type WeekHours = (DayHours | null)[];

export interface AssistantSettings {
  assistant_name: string;
  tone: string;
  handoff_rules: string;
  handoff_text: string;
  after_hours_text: string;
  faqs: Faq[];
  /** `null` until the team sets a schedule: the bot then never mentions one. */
  hours: WeekHours | null;
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  assistant_name: "Alonzo",
  tone: "Español de Perú, de tú, cálido, natural y breve.",
  handoff_rules:
    "Deriva a un asesor si el cliente pide hablar con una persona, está molesto, quiere negociar el precio o pregunta algo que no está en la información.",
  handoff_text: "Te comunico con un asesor. Te escribirá por este mismo chat.",
  after_hours_text:
    "Ahora estamos fuera del horario de atención. Un asesor te escribirá por este mismo chat cuando volvamos.",
  faqs: [],
  hours: null,
};

const COLUMNS =
  "assistant_name, tone, handoff_rules, handoff_text, after_hours_text, faqs, hours";

/** `configured` is false while the account runs on the defaults. */
export async function loadAssistantSettings(
  db: SupabaseClient,
  accountId: string,
): Promise<{ settings: AssistantSettings; configured: boolean }> {
  const { data, error } = await db
    .from("assistant_settings")
    .select(COLUMNS)
    .eq("account_id", accountId)
    .maybeSingle();
  if (error) throw new Error(`loadAssistantSettings failed: ${error.message}`);
  return {
    settings: { ...DEFAULT_ASSISTANT_SETTINGS, ...((data as Partial<AssistantSettings> | null) ?? {}) },
    configured: !!data,
  };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const LIMITS = { tone: 1000, handoff_rules: 2000, handoff_text: 1000, after_hours_text: 1000 } as const;

export type SettingsError = "name" | "text" | "faqs" | "hours";

/** Validate what the panel sends. Returns clean settings or what is wrong. */
export function parseAssistantSettings(
  raw: unknown,
): { ok: true; settings: AssistantSettings } | { ok: false; error: SettingsError } {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

  const assistant_name = text("assistant_name");
  if (!assistant_name || assistant_name.length > 40) return { ok: false, error: "name" };

  const texts = {
    tone: text("tone"),
    handoff_rules: text("handoff_rules"),
    handoff_text: text("handoff_text"),
    after_hours_text: text("after_hours_text"),
  };
  if (!texts.handoff_text || !texts.after_hours_text) return { ok: false, error: "text" };
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    if (texts[key].length > LIMITS[key]) return { ok: false, error: "text" };
  }

  if (!Array.isArray(input.faqs) || input.faqs.length > 50) return { ok: false, error: "faqs" };
  const faqs: Faq[] = [];
  for (const item of input.faqs as Partial<Faq>[]) {
    const question = typeof item?.question === "string" ? item.question.trim() : "";
    const answer = typeof item?.answer === "string" ? item.answer.trim() : "";
    if (!question && !answer) continue;
    if (!question || !answer || question.length > 300 || answer.length > 1000) {
      return { ok: false, error: "faqs" };
    }
    faqs.push({ question, answer });
  }

  let hours: WeekHours | null = null;
  if (input.hours != null) {
    if (!Array.isArray(input.hours) || input.hours.length !== 7) return { ok: false, error: "hours" };
    hours = [];
    for (const day of input.hours as (Partial<DayHours> | null)[]) {
      if (day === null) {
        hours.push(null);
        continue;
      }
      const { open, close } = day ?? {};
      if (!open || !close || !TIME.test(open) || !TIME.test(close) || open >= close) {
        return { ok: false, error: "hours" };
      }
      hours.push({ open, close });
    }
    if (hours.every((day) => day === null)) hours = null;
  }

  return { ok: true, settings: { assistant_name, ...texts, faqs, hours } };
}

/** Open right now, Lima time. No schedule configured counts as open. */
export function isOpen(hours: WeekHours | null, now: Date = new Date()): boolean {
  if (!hours) return true;
  // Peru is UTC-5 all year.
  const lima = new Date(now.getTime() - 5 * 60 * 60 * 1000);
  const day = hours[lima.getUTCDay()];
  if (!day) return false;
  const time = lima.toISOString().slice(11, 16);
  return time >= day.open && time < day.close;
}

export function handoffMessage(settings: AssistantSettings, now: Date = new Date()): string {
  return isOpen(settings.hours, now) ? settings.handoff_text : settings.after_hours_text;
}
