import type { SupabaseClient } from "@supabase/supabase-js";

import { isPropertyOfferable, type Property, type PropertyKind } from "@/lib/properties";
import { normalizeText } from "./text-match";

const KIND_LABEL: Record<PropertyKind, string> = { house: "Casa", apartment: "Departamento" };
const KIND_WORDS: Record<PropertyKind, RegExp> = {
  house: /\b(casa|casas)\b/,
  apartment: /\b(departamento|departamentos|depa|depas|dpto|dptos)\b/,
};

export const PROPERTY_REPLY_PREFIX = "prop:";
export const OTHER_REPLY_ID = "prop:other";
export const DEFAULT_OTHER_LABEL = "Busco otra cosa";

const MAX_BUTTON_TITLE = 20;
const MAX_ROW_TITLE = 24;
const MAX_ROW_DESCRIPTION = 72;
/** WhatsApp lists hold ten rows; one is "something else". */
const MAX_LISTED = 9;
const MAX_CAPTION = 1024;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

export async function loadProperties(db: SupabaseClient, accountId: string): Promise<Property[]> {
  const { data, error } = await db
    .from("properties")
    .select("*")
    .eq("account_id", accountId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`loadProperties failed: ${error.message}`);
  return (data ?? []) as Property[];
}

export interface MenuOption {
  id: string;
  title: string;
  description?: string;
}

export interface PropertyMenu {
  kind: "buttons" | "list";
  options: MenuOption[];
}

function uniqueOfKind(properties: Property[], kind: PropertyKind): Property | null {
  const matches = properties.filter((p) => p.kind === kind);
  return matches.length === 1 ? matches[0] : null;
}

/** Buttons while they fit ("Casa" / "Departamento"), a list otherwise. */
export function buildPropertyMenu(
  offerable: Property[],
  otherLabel: string = DEFAULT_OTHER_LABEL,
): PropertyMenu {
  const titled = offerable.slice(0, MAX_LISTED).map((p) => ({
    property: p,
    title: uniqueOfKind(offerable, p.kind) ? KIND_LABEL[p.kind] : p.name,
  }));
  const asButtons = titled.length <= 2 && titled.every((o) => o.title.length <= MAX_BUTTON_TITLE);
  const options: MenuOption[] = titled.map(({ property, title }) =>
    asButtons
      ? { id: `${PROPERTY_REPLY_PREFIX}${property.id}`, title }
      : {
          id: `${PROPERTY_REPLY_PREFIX}${property.id}`,
          title: clip(property.name, MAX_ROW_TITLE),
          description: clip(property.zone ?? "", MAX_ROW_DESCRIPTION) || undefined,
        },
  );
  options.push({ id: OTHER_REPLY_ID, title: clip(otherLabel, MAX_BUTTON_TITLE) });
  return { kind: asButtons ? "buttons" : "list", options };
}

/** The one listing a text names, by name, zone or kind. */
export function mentioned(text: string, properties: Property[]): Property | null {
  const typed = ` ${normalizeText(text)} `;
  const byName = properties.filter((p) => typed.includes(` ${normalizeText(p.name)} `));
  if (byName.length === 1) return byName[0];
  const byZone = properties.filter((p) => p.zone && typed.includes(` ${normalizeText(p.zone)} `));
  if (byZone.length === 1) return byZone[0];
  const kinds = (Object.keys(KIND_WORDS) as PropertyKind[]).filter((k) => KIND_WORDS[k].test(typed));
  return kinds.length === 1 ? uniqueOfKind(properties, kinds[0]) : null;
}

/** What a reply to the menu picked: a listing, "other", or nothing recognisable. */
export function matchPropertyReply(
  reply: { id?: string; text?: string },
  offerable: Property[],
  otherLabel: string = DEFAULT_OTHER_LABEL,
): Property | "other" | null {
  if (reply.id) {
    if (reply.id === OTHER_REPLY_ID) return "other";
    return offerable.find((p) => `${PROPERTY_REPLY_PREFIX}${p.id}` === reply.id) ?? null;
  }
  const text = normalizeText(reply.text ?? "");
  if (!text) return null;
  if (text === normalizeText(otherLabel) || /\b(otra cosa|ninguna|ninguno|otro|otra)\b/.test(text)) {
    return "other";
  }
  return mentioned(text, offerable);
}

/** As it is written in Peru, whatever the panel's language. */
function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat("es-PE", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })
    .format(amount)
    .replace(/^\$/, currency === "USD" ? "US$" : "$")
    .replace(/\u00a0/g, " ");
}

/** The listing an ad is about. Only when it is unmistakable. */
export function matchAd(
  ad: { headline?: string; body?: string } | null | undefined,
  offerable: Property[],
): Property | null {
  if (!ad) return null;
  return mentioned([ad.headline, ad.body].filter(Boolean).join(" "), offerable);
}

export function formatPrice(property: Pick<Property, "price" | "currency">): string | null {
  return property.price ? formatAmount(Number(property.price), property.currency) : null;
}

/** A service room listed on its own line isn't in the bedroom count. */
const SERVICE_ROOM = /^(1 )?(dormitorio|habitacion|cuarto) de servicio$/;

function facts(property: Property): string {
  const service = featureLines(property).some((line) => SERVICE_ROOM.test(normalizeText(line)));
  return [
    property.area_m2 != null && `${property.area_m2} m²`,
    property.bedrooms != null &&
      `${property.bedrooms} ${property.bedrooms === 1 ? "dormitorio" : "dormitorios"}${service ? " más 1 de servicio" : ""}`,
    property.bathrooms != null && `${property.bathrooms} ${property.bathrooms === 1 ? "baño" : "baños"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function featureLines(property: Property): string[] {
  return (property.features ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Paperwork, costs and services: told only when asked, never in the summary. */
const ONLY_IF_ASKED =
  /\b(alcabala|impuestos?|cocheras?|garajes?|estacionamientos?|separacion|inicial|bancos?|creditos?|hipotec\w*|financia\w*|registros publicos|sunarp|cargas|vigilancia|vigilante|seguridad|mantenimiento|mascotas?|antiguedad|termas?|tanques?)\b/;

/** Everything written down about a listing, one fact per line; never the price. */
export function factLines(property: Property): string[] {
  return [...featureLines(property), ...facts(property).split(" · ").filter(Boolean)];
}

/**
 * The answer to "how much?", or `null` when it isn't clear which listing or
 * it can't be offered: never the price of a different one.
 */
export function priceReply(
  text: string,
  currentId: unknown,
  properties: Property[],
): string | null {
  const typed = ` ${normalizeText(text)} `;
  const offerable = properties.filter(isPropertyOfferable);
  const kinds = (Object.keys(KIND_WORDS) as PropertyKind[]).filter((k) => KIND_WORDS[k].test(typed));
  const current =
    offerable.find((p) => p.id === currentId) ?? (offerable.length === 1 ? offerable[0] : null);
  const property =
    mentioned(text, properties) ??
    (current && kinds.every((kind) => kind === current.kind) ? current : null);
  if (!property || !isPropertyOfferable(property)) return null;
  return `El precio de ${property.name} es ${formatPrice(property)}.`;
}

/** The photo caption: only what the property is like. The price and the rest are told when asked. Whole feature lines only, within WhatsApp's limit. */
export function propertySummary(property: Property): string {
  const head = [
    `*${property.name}*`,
    property.zone && `📍 ${property.zone}`,
    facts(property),
  ].filter(Boolean) as string[];
  let summary = head.join("\n");
  let first = true;
  for (const line of featureLines(property)) {
    if (ONLY_IF_ASKED.test(normalizeText(line))) continue;
    const next = `${summary}${first ? "\n\n" : "\n"}• ${line}`;
    if (next.length > MAX_CAPTION) break;
    summary = next;
    first = false;
  }
  return summary.slice(0, MAX_CAPTION);
}

/** The listings as reference text for the AI, saying outright what is unknown. */
export function propertyKnowledge(properties: Property[]): string[] {
  return properties.map((p) => {
    const status = { available: "disponible", reserved: "reservada", unavailable: "no disponible" }[p.status];
    return [
      `${KIND_LABEL[p.kind]}: ${p.name}`,
      `Estado: ${status}`,
      p.zone && `Zona: ${p.zone}`,
      facts(p) && `Datos: ${facts(p)}`,
      `Precio: ${formatPrice(p) ?? "SIN DEFINIR (no lo inventes; deriva a un asesor)"}`,
      featureLines(p).length > 0 && `Ambientes: ${featureLines(p).join("; ")}`,
    ]
      .filter(Boolean)
      .join("\n");
  });
}

